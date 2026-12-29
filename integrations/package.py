"""Build or check the two public downloads using only the Python standard library."""
import argparse
import io
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
DOWNLOADS = ROOT.parent / "public" / "downloads"
PACKAGES = {
    "surstor-codex": ("SKILL.md",),
    "surstor-kimi": ("SKILL.md", "SETUP.md", "kimi.plugin.json", "locales/zh-CN.json"),
}


def package(name, files):
    # Only published files are eligible. Never include credentials or local config.
    entries = {f: (ROOT / name / f).read_text(encoding="utf-8") for f in files}
    skill = entries["SKILL.md"]
    if not re.match(r"^---\nname: " + name + r"\ndescription: [^\n]+\n---\n", skill):
        raise ValueError(f"Invalid skill header in {name}")
    for text in entries.values():
        if re.search(r"ss[mut]_[A-Za-z0-9_-]{43}|Bearer [A-Za-z0-9_-]{20,}", text):
            raise ValueError("Possible embedded credential")
    if name == "surstor-kimi":
        manifest = json.loads(entries["kimi.plugin.json"])
        expected = {"surstor": {
            "url": "https://surstor-dashboard-surstor.testing.lt/vault/api/usage-mcp",
            "bearerTokenEnvVar": "SURSTOR_KIMI_KEY",
            "enabledTools": ["surstor_check_connection", "surstor_report_usage"],
        }}
        if manifest["name"] != name or manifest["mcpServers"] != expected:
            raise ValueError("Unexpected Kimi server configuration")
        listing = manifest["interface"]
        translation = json.loads(entries["locales/zh-CN.json"])
        if listing["defaultLocale"] != "en-US" or listing["locales"] != "./locales/":
            raise ValueError("Unexpected Kimi locale configuration")
        for copy in (listing, translation):
            if not copy["tryPrompts"] or len(copy["shortDescription"]) > 20:
                raise ValueError("Invalid Kimi listing")
            if set(copy["mcpOverrides"]) != set(expected) or set(copy["skillOverrides"]) != {name}:
                raise ValueError("Kimi listing does not match the plugin")
    out = io.BytesIO()
    with ZipFile(out, "w") as archive:
        for filename, content in entries.items():
            # Codex installs a named directory. Kimi expects the manifest at the root.
            path = f"{name}/{filename}" if name == "surstor-codex" else filename
            info = ZipInfo(path)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, content.encode("utf-8"))
    return out.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Validate existing ZIPs without writing")
    args = parser.parse_args()
    for name, files in PACKAGES.items():
        content = package(name, files)
        path = DOWNLOADS / f"{name}.zip"
        if args.check:
            if path.read_bytes() != content:
                raise SystemExit(f"Stale {path.name}. Run python integrations/package.py")
        else:
            path.write_bytes(content)
        print(f"{path.name} OK")
