#!/usr/bin/env python3
"""Publish a non-APK file (script, library, archive, etc.) to the DarkByte store.

It uploads the file as a GitHub Release asset, adds a `kind: "file"` entry to
catalog.json and commits + pushes. The site shows it as a downloadable file
instead of an installable APK.

Example:
  python3 scripts/publish_extra.py /path/to/tool.sh \
      --name "Tool 1.0" --category Files \
      --description "What this file is for."
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import quote

from publish import (
    CATALOG_PATH,
    DEFAULT_REPO,
    ROOT,
    PublishError,
    copy_asset,
    git_commit_and_push,
    read_catalog,
    require_file,
    sanitize_filename,
    sanitize_tag,
    sha256_file,
    slugify,
    today_utc,
    upload_release,
    validate_image,
    write_catalog,
)

FILE_KEYS = [
    "id", "kind", "name", "developer", "category", "description", "key",
    "fileName", "fileUrl", "fileSize", "fileSha256", "iconUrl",
    "publishedAt", "updatedAt", "featured",
]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Publish a non-APK file to the DarkByte store (GitHub Release + catalog.json).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("file", type=Path, help="Path to the file to publish.")
    parser.add_argument("--name", help="Display name (default: file name without extension).")
    parser.add_argument("--id", dest="app_id", help="Catalog id/slug (default: derived from the name).")
    parser.add_argument("--category", help="Store category, e.g. Files, Tools, Libraries.")
    parser.add_argument("--developer", help="Developer or uploader name.")
    parser.add_argument("--description", help="Store description (required for a new file).")
    parser.add_argument("--description-file", type=Path, help="Read the description from a UTF-8 text file.")
    parser.add_argument("--release-notes", help="Release notes shown on GitHub (and on the site if set).")
    parser.add_argument("--key", help="Access/key code shown in a highlighted box on the item's detail page (omit to leave unchanged; pass \"\" to remove).")
    parser.add_argument("--icon", type=Path, help="Icon image to copy into icons/.")
    parser.add_argument("--featured", action=argparse.BooleanOptionalAction, default=None, help="Feature the file on the storefront.")
    parser.add_argument("--repo", default=DEFAULT_REPO, help=f"GitHub repo in owner/name form (default: {DEFAULT_REPO}).")
    parser.add_argument("--tag", help="Release tag (default: <id>-file).")
    parser.add_argument("--asset-name", help="Filename inside the release (default: original filename).")
    parser.add_argument("--dry-run", action="store_true", help="Print the planned entry without uploading or writing anything.")
    parser.add_argument("--no-push", action="store_true", help="Commit the catalog locally but skip git push.")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    source = require_file(args.file, "File")

    if args.description and args.description_file:
        raise PublishError("Use either --description or --description-file, not both.")
    description_arg = (args.description or "").strip()
    if args.description_file:
        description_arg = require_file(args.description_file, "Description file").read_text(encoding="utf-8").strip()

    if args.asset_name:
        asset_name = sanitize_filename(args.asset_name, source.name)
    else:
        asset_name = sanitize_filename(source.name, slugify(source.name))

    catalog = read_catalog()
    apps = catalog["apps"]
    existing_index = next(
        (i for i, app in enumerate(apps) if app.get("kind") == "file" and app.get("fileName") == asset_name),
        None,
    )
    existing = apps[existing_index] if existing_index is not None else None
    is_new = existing is None

    name = (args.name or (existing or {}).get("name") or source.stem).strip()
    app_id = slugify(args.app_id or (existing or {}).get("id") or name)
    clash = next(
        (app for i, app in enumerate(apps) if i != existing_index and slugify(str(app.get("id", ""))) == app_id),
        None,
    )
    if clash:
        raise PublishError(f"id '{app_id}' is already used by {clash.get('name', 'another item')}. Pass --id with a unique slug.")

    category = (args.category or (existing or {}).get("category") or "").strip()
    description = description_arg or str((existing or {}).get("description") or "").strip()
    developer = (args.developer if args.developer is not None else (existing or {}).get("developer") or "").strip()
    if not description or not category:
        missing = []
        if not description:
            missing.append("--description (or --description-file)")
        if not category:
            missing.append("--category")
        raise PublishError(("New file needs " if is_new else "File needs ") + " and ".join(missing) + ".")

    today = today_utc()
    tag = sanitize_tag(args.tag or f"{app_id}-file")
    file_url = f"https://github.com/{args.repo}/releases/download/{quote(tag, safe='')}/{quote(asset_name, safe='')}"
    notes = (args.release_notes or "").strip() or f"{name} — file added to DarkByte."

    changed_files: list[Path] = []
    icon_url = str((existing or {}).get("iconUrl") or "")
    icon_source: Path | None = None
    if args.icon:
        icon_source = validate_image(args.icon, "Icon")
        suffix = ".jpg" if icon_source.suffix.lower() == ".jpeg" else icon_source.suffix.lower()
        icon_dest = ROOT / "icons" / f"{app_id}{suffix}"
        icon_url = icon_dest.relative_to(ROOT).as_posix()
        if not args.dry_run:
            copy_asset(icon_source, icon_dest)
            changed_files.append(icon_dest)

    featured = args.featured if args.featured is not None else bool((existing or {}).get("featured", False))
    entry: dict = dict(existing or {})
    entry.update({
        "id": app_id,
        "kind": "file",
        "name": name,
        "category": category,
        "description": description,
        "fileName": asset_name,
        "fileUrl": file_url,
        "fileSize": source.stat().st_size,
        "fileSha256": sha256_file(source),
        "publishedAt": str((existing or {}).get("publishedAt") or today),
        "updatedAt": today,
        "featured": bool(featured),
    })
    for key, value in (("developer", developer), ("iconUrl", icon_url), ("releaseNotes", (args.release_notes or "").strip())):
        if value:
            entry[key] = value
        elif key == "developer":
            entry.pop(key, None)
    if args.key is not None:
        access_key = args.key.strip()
        if access_key:
            entry["key"] = access_key
        else:
            entry.pop("key", None)
    ordered = {key: entry[key] for key in FILE_KEYS if key in entry}
    ordered.update({key: value for key, value in entry.items() if key not in ordered})

    if args.dry_run:
        print("DRY RUN — nothing was uploaded, copied, or written.")
        print(f"  file       : {name} ({app_id})")
        print(f"  filename   : {asset_name}")
        print(f"  size       : {source.stat().st_size} bytes")
        print(f"  release    : {args.repo} @ {tag}")
        print(f"  action     : {'add new file' if is_new else 'update existing file'}")
        if icon_source:
            print(f"  icon       : {icon_source} → {icon_url}")
        print("\nCatalog entry that would be written:\n")
        print(json.dumps(ordered, indent=2, ensure_ascii=False))
        return 0

    print(f"{'Adding' if is_new else 'Updating'} {name} ({asset_name})…")
    upload_release(source, args.repo, tag, asset_name, name, "file", notes, title=name)

    if existing_index is not None:
        apps[existing_index] = ordered
    else:
        apps.append(ordered)
    catalog["updatedAt"] = today
    write_catalog(catalog)
    changed_files.insert(0, CATALOG_PATH)

    git_commit_and_push(name, "file", changed_files, args.no_push)
    print(f"Published: {file_url}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PublishError as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
    except KeyboardInterrupt:
        print("\naborted", file=sys.stderr)
        raise SystemExit(130)
