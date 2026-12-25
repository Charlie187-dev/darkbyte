#!/usr/bin/env python3
"""Publish an APK to the DarkByte store.

What it does
  1. Reads the APK (package, version, label, minSdk) with aapt2.
  2. Verifies the APK signature with apksigner (and blocks signer changes on updates).
  3. Uploads the APK to a GitHub Release (gh release create / upload).
  4. Updates catalog.json (plus icons/ and screenshots/ when supplied).
  5. Commits and pushes the catalog change.

Typical use
  python3 scripts/publish.py ../darkbyte/MyApp.apk \
      --category Tools \
      --description "What the app does." \
      --release-notes "First public release." \
      --icon /path/to/icon.png \
      --screenshot /path/to/shot1.png --screenshot /path/to/shot2.png \
      --featured

Updating an existing app: run again with the new APK. Description, category,
icon and screenshots are kept unless you pass them again. The app id is matched
by packageName, so keep your keystore and bump versionCode in the build.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "catalog.json"
DEFAULT_REPO = "Charlie187-dev/darkbyte"
ALLOWED_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".svg"}
ORDERED_KEYS = [
    "id", "name", "developer", "packageName", "versionName", "versionCode",
    "category", "description", "key", "releaseNotes", "iconUrl", "screenshots",
    "apkUrl", "apkSize", "apkSha256", "signerSha256", "signatureStatus", "minSdk",
    "publishedAt", "updatedAt", "featured",
]


class PublishError(RuntimeError):
    pass


def run(cmd: list[str], *, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    completed = subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        raise PublishError(f"Command failed: {' '.join(cmd[:4])} …\n{detail[:900]}")
    return completed


def today_utc() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def slugify(value: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return base or "app"


def sanitize_filename(value: str, fallback: str) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", value).strip(".-")
    name = re.sub(r"-{2,}", "-", name)
    return name or fallback


def sanitize_tag(value: str) -> str:
    tag = re.sub(r"[^A-Za-z0-9._-]+", "-", value).strip(".-")
    tag = re.sub(r"\.{2,}", ".", tag)
    if not tag:
        raise PublishError("Could not build a valid release tag. Pass --tag explicitly.")
    return tag


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def require_file(path: Path, label: str) -> Path:
    resolved = path.expanduser().resolve()
    if not resolved.is_file():
        raise PublishError(f"{label} not found: {resolved}")
    return resolved


def parse_badging(apk: Path) -> dict:
    aapt2 = shutil.which("aapt2") or shutil.which("aapt")
    if not aapt2:
        raise PublishError("aapt2 was not found on PATH. Install Android build-tools first.")
    output = run([aapt2, "dump", "badging", str(apk)]).stdout

    package_line = next((line for line in output.splitlines() if line.startswith("package: ")), "")
    if not package_line:
        raise PublishError("aapt2 could not read a package line from this APK.")
    fields = dict(re.findall(r"(\w+)='([^']*)'", package_line))
    package = fields.get("name", "").strip()
    if not package:
        raise PublishError("The APK has no package name.")
    try:
        version_code = int(fields.get("versionCode", "0") or "0")
    except ValueError as exc:
        raise PublishError(f"Unexpected versionCode in APK: {fields.get('versionCode')!r}") from exc

    def grab(pattern: str) -> str:
        match = re.search(pattern, output, re.MULTILINE)
        return match.group(1).strip() if match else ""

    label = grab(r"^application-label:'([^']*)'") or grab(r"^application-label-[^:]*:'([^']*)'")
    min_sdk_raw = grab(r"^(?:minSdkVersion|sdkVersion):'(\d+)'")
    icons = [
        (int(density), path)
        for density, path in re.findall(r"^application-icon-(\d+):'([^']*)'", output, re.MULTILINE)
        if not path.lower().endswith(".xml")
    ]
    icons.sort(key=lambda item: item[0])
    return {
        "package": package,
        "versionCode": version_code,
        "versionName": fields.get("versionName", "").strip(),
        "label": label,
        "minSdk": int(min_sdk_raw) if min_sdk_raw else None,
        "iconPath": icons[-1][1] if icons else "",
    }


def parse_signer(apk: Path) -> tuple[str | None, str | None]:
    """Verify the APK signature. Returns (certificate SHA-256 or None, error detail or None)."""
    apksigner = shutil.which("apksigner")
    if not apksigner:
        raise PublishError("apksigner was not found on PATH. Install Android build-tools first.")
    result = subprocess.run([apksigner, "verify", "--print-certs", str(apk)], capture_output=True, text=True)
    if result.returncode != 0:
        return None, (result.stderr or result.stdout).strip()[:700] or "apksigner verify failed"
    match = re.search(r"certificate SHA-256 digest:\s*([0-9a-fA-F]{64})", result.stdout)
    if not match:
        return None, "apksigner did not report a SHA-256 signer certificate."
    return match.group(1).lower(), None


def read_catalog() -> dict:
    if not CATALOG_PATH.exists():
        return {
            "schema": 1,
            "store": {"name": "DarkByte", "tagline": "Apps, straight from the source."},
            "updatedAt": today_utc(),
            "apps": [],
        }
    try:
        data = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise PublishError(f"catalog.json is not valid JSON: {exc}") from exc
    if not isinstance(data, dict) or not isinstance(data.get("apps"), list):
        raise PublishError('catalog.json must be an object with an "apps" array.')
    return data


def write_catalog(catalog: dict) -> None:
    CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = CATALOG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, CATALOG_PATH)


def validate_image(path: Path, label: str) -> Path:
    resolved = require_file(path, label)
    if resolved.suffix.lower() not in ALLOWED_IMAGE_SUFFIXES:
        allowed = ", ".join(sorted(ALLOWED_IMAGE_SUFFIXES))
        raise PublishError(f"{label} must be one of: {allowed} (got {resolved.name})")
    return resolved


def copy_asset(source: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, dest)


def gh_binary() -> str:
    gh = shutil.which("gh")
    if not gh:
        raise PublishError("GitHub CLI (gh) not found. Install it and run `gh auth login` first.")
    return gh


def upload_release(
    apk: Path, repo: str, tag: str, asset_name: str, name: str, version: str, notes: str, *, title: str | None = None
) -> None:
    gh = gh_binary()
    view = subprocess.run([gh, "release", "view", tag, "--repo", repo], capture_output=True, text=True)
    with tempfile.TemporaryDirectory(prefix="darkbyte-release-") as tmp:
        staged = Path(tmp) / asset_name
        try:
            os.link(apk, staged)
        except (AttributeError, OSError):
            shutil.copy2(apk, staged)

        if view.returncode == 0:
            print(f"Release {tag} exists on {repo}; uploading {asset_name} with --clobber…")
            run([gh, "release", "upload", tag, str(staged), "--repo", repo, "--clobber"])
        else:
            print(f"Creating release {tag} on {repo}…")
            run([
                gh, "release", "create", tag, str(staged),
                "--repo", repo,
                "--title", title or f"{name} v{version}",
                "--notes", notes or f"Version {version}",
            ])


def git_commit_and_push(name: str, version: str, files: list[Path], no_push: bool) -> None:
    git = shutil.which("git")
    if not git:
        raise PublishError("git not found on PATH.")
    inside = subprocess.run([git, "-C", str(ROOT), "rev-parse", "--is-inside-work-tree"], capture_output=True, text=True)
    if inside.returncode != 0:
        raise PublishError("This folder is not a git clone yet. Initialise the repo and add a remote before publishing.")
    rel_paths = [path.resolve().relative_to(ROOT.resolve()).as_posix() for path in files]
    run([git, "-C", str(ROOT), "add", "--", *rel_paths])
    status = run([git, "-C", str(ROOT), "status", "--porcelain", "--", *rel_paths]).stdout
    if not status.strip():
        print("Catalog already up to date — nothing to commit.")
        return
    run([git, "-C", str(ROOT), "commit", "-m", f"Publish {name} {version}", "--", *rel_paths])
    if no_push:
        print("Committed locally (--no-push). Push when ready.")
        return
    push = subprocess.run([git, "-C", str(ROOT), "push"], capture_output=True, text=True)
    if push.returncode != 0:
        raise PublishError(
            "Committed locally, but `git push` failed:\n"
            + (push.stderr or push.stdout or "").strip()[:700]
            + "\nFix the remote/upstream, then push manually."
        )
    print("Pushed catalog update.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Publish an APK to the DarkByte store (GitHub Releases + catalog.json).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("apk", type=Path, help="Path to the signed APK.")
    parser.add_argument("--name", help="Display name (default: app label inside the APK).")
    parser.add_argument("--id", dest="app_id", help="Catalog id/slug (default: derived from the name).")
    parser.add_argument("--category", help="Store category, e.g. Tools, Games, Media.")
    parser.add_argument("--developer", help="Developer or publisher name.")
    parser.add_argument("--description", help="Store description (required for a new app).")
    parser.add_argument("--description-file", type=Path, help="Read the description from a UTF-8 text file.")
    parser.add_argument("--release-notes", help="What's new in this version (also used as GitHub release notes).")
    parser.add_argument("--key", help="Access/key code shown in a highlighted box on the app's detail page (omit to leave unchanged; pass \"\" to remove).")
    parser.add_argument("--icon", type=Path, help="Icon image to copy into icons/.")
    parser.add_argument("--screenshot", type=Path, action="append", help="Screenshot to copy into screenshots/ (repeatable).")
    parser.add_argument("--featured", action=argparse.BooleanOptionalAction, default=None, help="Feature the app on the storefront.")
    parser.add_argument("--repo", default=DEFAULT_REPO, help=f"GitHub repo in owner/name form (default: {DEFAULT_REPO}).")
    parser.add_argument("--tag", help="Release tag (default: <package>-v<versionName>).")
    parser.add_argument("--asset-name", help="APK filename inside the release (default: <Name>-<versionName>.apk).")
    parser.add_argument("--allow-signer-change", action="store_true", help="Allow updating an app whose signer certificate changed.")
    parser.add_argument("--allow-unsigned", action="store_true", help="Publish an APK whose signature does not verify (flagged as unsigned on the site).")
    parser.add_argument("--allow-downgrade", action="store_true", help="Allow publishing a lower versionCode than the catalog has.")
    parser.add_argument("--dry-run", action="store_true", help="Parse and print the planned entry without uploading or writing anything.")
    parser.add_argument("--no-push", action="store_true", help="Commit the catalog locally but skip git push.")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    apk = require_file(args.apk, "APK")
    if apk.suffix.lower() != ".apk":
        raise PublishError("The file must have an .apk extension.")

    if args.description and args.description_file:
        raise PublishError("Use either --description or --description-file, not both.")
    description_arg = (args.description or "").strip()
    if args.description_file:
        desc_path = require_file(args.description_file, "Description file")
        description_arg = desc_path.read_text(encoding="utf-8").strip()

    catalog = read_catalog()
    parsed = parse_badging(apk)
    package = parsed["package"]
    version_code = parsed["versionCode"]
    version_name = parsed["versionName"]
    signer, signer_error = parse_signer(apk)
    if signer is None and not args.allow_unsigned:
        raise PublishError(
            "APK signature check failed:\n"
            + (signer_error or "unknown error")
            + "\nFix the signing, or pass --allow-unsigned to publish it anyway (the site will flag it as unsigned)."
        )
    if signer is None:
        print("warning: APK signature did not verify; publishing as unsigned.", file=sys.stderr)

    apps = catalog["apps"]
    existing_index = next((i for i, app in enumerate(apps) if app.get("packageName") == package), None)
    existing = apps[existing_index] if existing_index is not None else None
    is_new = existing is None

    name = (args.name or (existing or {}).get("name") or parsed["label"] or package).strip()
    app_id = slugify(args.app_id or (existing or {}).get("id") or name)
    clash = next(
        (app for i, app in enumerate(apps) if i != existing_index and slugify(str(app.get("id", ""))) == app_id),
        None,
    )
    if clash:
        raise PublishError(f"id '{app_id}' is already used by {clash.get('name', 'another app')}. Pass --id with a unique slug.")

    category = (args.category or (existing or {}).get("category") or "").strip()
    description = description_arg or str((existing or {}).get("description") or "").strip()
    developer = (args.developer if args.developer is not None else (existing or {}).get("developer") or "").strip()
    release_notes = (args.release_notes if args.release_notes is not None else "").strip()
    if not release_notes:
        release_notes = f"Version {version_name}" if version_name else f"Version {version_code}"

    if is_new:
        missing = []
        if not description:
            missing.append("--description (or --description-file)")
        if not category:
            missing.append("--category")
        if missing:
            raise PublishError("New app needs " + " and ".join(missing) + ".")
    elif not description:
        raise PublishError("Existing app has no description in catalog.json; pass --description.")
    if not category:
        raise PublishError("Category cannot be empty; pass --category.")

    if existing:
        old_code = int(existing.get("versionCode") or 0)
        if version_code < old_code and not args.allow_downgrade:
            raise PublishError(
                f"versionCode {version_code} is lower than the catalog's {old_code}. "
                "Android won't install it over the current build; bump versionCode or pass --allow-downgrade."
            )
        old_signer = (existing.get("signerSha256") or "").lower()
        if old_signer and signer and old_signer != signer and not args.allow_signer_change:
            raise PublishError(
                "Signer certificate changed. Android rejects updates signed with a different key. "
                "Rebuild with the same keystore, or pass --allow-signer-change if the change is intentional."
            )

    # ---- Work out icon / screenshots ----
    changed_files: list[Path] = []
    icon_url = str((existing or {}).get("iconUrl") or "")

    icon_source: Path | None = None
    icon_dest: Path | None = None
    if args.icon:
        icon_source = validate_image(args.icon, "Icon")
        suffix = ".jpg" if icon_source.suffix.lower() == ".jpeg" else icon_source.suffix.lower()
        icon_dest = ROOT / "icons" / f"{app_id}{suffix}"
        icon_url = icon_dest.relative_to(ROOT).as_posix()
        if not args.dry_run:
            copy_asset(icon_source, icon_dest)
            changed_files.append(icon_dest)
    elif not icon_url and parsed["iconPath"]:
        embedded = parsed["iconPath"]
        suffix = Path(embedded).suffix.lower()
        if suffix in ALLOWED_IMAGE_SUFFIXES:
            icon_dest = ROOT / "icons" / f"{app_id}{'.jpg' if suffix == '.jpeg' else suffix}"
            icon_url = icon_dest.relative_to(ROOT).as_posix()
            if not args.dry_run:
                try:
                    with zipfile.ZipFile(apk) as archive:
                        data = archive.read(embedded)
                    icon_dest.parent.mkdir(parents=True, exist_ok=True)
                    icon_dest.write_bytes(data)
                    changed_files.append(icon_dest)
                except (KeyError, zipfile.BadZipFile, OSError):
                    icon_url = str((existing or {}).get("iconUrl") or "")
                    icon_dest = None

    screenshots: list[str] = []
    screenshot_sources: list[Path] = []
    if args.screenshot:
        for index, raw in enumerate(args.screenshot, 1):
            source = validate_image(raw, f"Screenshot #{index}")
            suffix = ".jpg" if source.suffix.lower() == ".jpeg" else source.suffix.lower()
            dest = ROOT / "screenshots" / f"{app_id}-{index}{suffix}"
            screenshots.append(dest.relative_to(ROOT).as_posix())
            screenshot_sources.append(source)
            if not args.dry_run:
                copy_asset(source, dest)
                changed_files.append(dest)
    else:
        screenshots = [shot for shot in (existing or {}).get("screenshots", []) if isinstance(shot, str)]

    # ---- Release metadata ----
    tag = sanitize_tag(args.tag or f"{package}-v{version_name or version_code}")
    asset_base = sanitize_filename(name, slugify(name))
    default_asset = f"{asset_base}-{version_name or version_code}.apk"
    asset_name = sanitize_filename(args.asset_name or default_asset, default_asset)
    if not asset_name.lower().endswith(".apk"):
        asset_name += ".apk"
    apk_url = f"https://github.com/{args.repo}/releases/download/{quote(tag, safe='')}/{quote(asset_name, safe='')}"

    featured = args.featured if args.featured is not None else bool((existing or {}).get("featured", False))
    today = today_utc()
    entry: dict = dict(existing or {})
    entry.update({
        "id": app_id,
        "name": name,
        "packageName": package,
        "versionCode": version_code,
        "category": category,
        "description": description,
        "releaseNotes": release_notes,
        "apkUrl": apk_url,
        "apkSize": apk.stat().st_size,
        "apkSha256": sha256_file(apk),
        "updatedAt": today,
        "featured": bool(featured),
    })
    for key, value in (
        ("developer", developer),
        ("versionName", version_name),
        ("iconUrl", icon_url),
        ("minSdk", parsed["minSdk"]),
    ):
        if value not in (None, ""):
            entry[key] = value
    if args.key is not None:
        access_key = args.key.strip()
        if access_key:
            entry["key"] = access_key
        else:
            entry.pop("key", None)
    if signer:
        entry["signerSha256"] = signer
        entry.pop("signatureStatus", None)
    else:
        entry.pop("signerSha256", None)
        entry["signatureStatus"] = "unsigned"
    if screenshots:
        entry["screenshots"] = screenshots
    else:
        entry.pop("screenshots", None)
    entry.setdefault("publishedAt", today)
    ordered = {key: entry[key] for key in ORDERED_KEYS if key in entry}
    ordered.update({key: value for key, value in entry.items() if key not in ordered})

    if args.dry_run:
        print("DRY RUN — nothing was uploaded, copied, or written.")
        print(f"  app        : {name} ({app_id})")
        print(f"  package    : {package}")
        print(f"  version    : {version_name or version_code} (code {version_code})")
        print(f"  signer     : {signer or 'UNSIGNED (signature did not verify)'}")
        print(f"  release    : {args.repo} @ {tag} → {asset_name}")
        print(f"  action     : {'add new app' if is_new else 'update existing app'}")
        if icon_dest:
            print(f"  icon       : {icon_source or parsed['iconPath']} → {icon_url}")
        for source, dest in zip(screenshot_sources, screenshots):
            print(f"  screenshot : {source} → {dest}")
        print("\nCatalog entry that would be written:\n")
        print(json.dumps(ordered, indent=2, ensure_ascii=False))
        return 0

    if is_new:
        print(f"Adding {name} ({package}) {version_name or version_code} with versionCode {version_code}.")
    else:
        print(f"Updating {name} ({package}) → {version_name or version_code} with versionCode {version_code}.")

    upload_release(apk, args.repo, tag, asset_name, name, version_name or str(version_code), release_notes)

    if existing_index is not None:
        apps[existing_index] = ordered
    else:
        apps.append(ordered)
    catalog["updatedAt"] = today
    write_catalog(catalog)
    changed_files.insert(0, CATALOG_PATH)

    git_commit_and_push(name, version_name or str(version_code), changed_files, args.no_push)
    print(f"Published: {apk_url}")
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
