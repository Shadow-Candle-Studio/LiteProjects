"""Static consistency check for the n8n workflow JSON.

Catches the class of bug that only shows up at runtime inside n8n:
a $('Node Name') reference to a node that does not exist, or a field that
the referenced node never produces.
"""
import json
import re
import sys
from pathlib import Path

WF = Path(__file__).resolve().parent / "coinduel-art-pipeline.json"

d = json.loads(WF.read_text(encoding="utf-8"))
nodes = {n["name"]: n for n in d["nodes"]}

REF = re.compile(r"\$\('([^']+)'\)")
FIELD = re.compile(r"\$\('([^']+)'\)\.first\(\)\.json\.([A-Za-z_0-9]+)")

problems = []

# 1) every $('Node') target exists
for name, node in nodes.items():
    blob = json.dumps(node.get("parameters", {}), ensure_ascii=False)
    for ref in sorted(set(REF.findall(blob))):
        if ref not in nodes:
            problems.append(f"{name}: references missing node {ref!r}")

# 2) every referenced .field is actually produced by that node
PRODUCED = {
    "Config": {"sheetId", "approvedRootFolderId", "rejectedFolderId",
               "pipelineUrl", "pipelineToken", "reprocessDone", "createThemeFolder"},
    "Parse Filename": {"valid", "problems", "asset_id", "originalName", "ext",
                       "driveFileId", "mimeType", "webViewLink"},
    "Resolve Task + Build Params": {
        "ok", "found", "alreadyDone", "asset_id", "driveName", "driveFileId",
        "row_number", "layer_type", "theme", "description", "prompt", "specs",
        "ref_image", "width", "height", "fill_min", "fill_max", "need_cutout",
        "punch_holes", "allow_edge_bleed", "shadow_opacity", "reason",
    },
    "Pipeline: Cutout + QA + Finish": {
        "ok", "status", "error_reason", "warnings", "metrics", "finish",
        "output_base64", "asset_id", "layer_type", "theme", "source",
        "cutout", "output_path", "output_sha1", "output_bytes", "output_size",
        "metrics_final", "elapsed_ms", "failures", "pipeline_version",
    },
    "Attach Theme Folder": {"themeFolderId", "themeFolderName"},
    "Drive: Upload Approved": {"webViewLink", "id", "name"},
    "QA Passed?": {"status"},
    "Asset Known?": {"ok"},
    "Raw to Base64": {"image_base64"},
}

for name, node in nodes.items():
    blob = json.dumps(node.get("parameters", {}), ensure_ascii=False)
    for ref, field in sorted(set(FIELD.findall(blob))):
        if ref not in nodes:
            continue
        produced = PRODUCED.get(ref)
        if produced is not None and field not in produced:
            problems.append(f"{name}: reads .{field} from {ref!r}, which does not produce it")

# 3) every node except triggers has an inbound connection
inbound = set()
for src, v in d.get("connections", {}).items():
    for group in v.get("main", []):
        for c in group:
            inbound.add(c["node"])

for name, node in nodes.items():
    if str(node["type"]).endswith("Trigger"):
        continue
    if name not in inbound:
        problems.append(f"{name}: unreachable (no inbound connection)")

# 4) every connection source/target exists
for src in d.get("connections", {}):
    if src not in nodes:
        problems.append(f"connection from missing node {src!r}")

# 5) n8n node parameters must name operations that actually exist.
#
# A workflow referencing a nonexistent operation imports "fine" but shows a red
# "!" on the node and refuses to activate - n8n cannot render the parameter
# form. This bit us with {resource: folder, operation: search}, which only
# exists in some builds. Keep this list to what is available across the common
# n8n versions.
DRIVE_RESOURCE_OPS = {
    "file": {
        "copy", "createFromText", "delete", "download", "list", "move",
        "share", "update", "upload", "get", "search",
    },
    "folder": {"create", "delete", "share"},   # <-- no "search" / "list" here
}

for name, node in nodes.items():
    t = str(node["type"])
    p = node.get("parameters", {})
    if t.endswith("googleDrive"):
        res = p.get("resource") or "file"
        op = p.get("operation")
        if res not in DRIVE_RESOURCE_OPS:
            problems.append(f"{name}: unknown googleDrive resource {res!r}")
        elif op and op not in DRIVE_RESOURCE_OPS[res]:
            problems.append(
                f"{name}: googleDrive resource={res!r} has no operation {op!r} "
                f"(valid: {sorted(DRIVE_RESOURCE_OPS[res])})")
        elif not op:
            problems.append(f"{name}: googleDrive node has no operation set")

    if t.endswith("googleSheets"):
        op = p.get("operation")
        valid = {"append", "appendOrUpdate", "clear", "create", "delete",
                 "read", "remove", "update"}
        if not op:
            problems.append(f"{name}: googleSheets node has no operation set")
        elif op not in valid:
            problems.append(
                f"{name}: googleSheets has no operation {op!r} "
                f"(valid: {sorted(valid)})")

    if t.endswith("googleDriveTrigger"):
        if not p.get("triggerOn"):
            problems.append(f"{name}: Drive trigger has no triggerOn set")

    # A Set node in manual-mapping mode REPLACES the item's JSON with only the
    # assigned fields. If it sits on the main path after the trigger, the file
    # name (and every other trigger field) disappears - which surfaces later as
    # the misleading "filename '' is not a valid <asset_id>.png". Require
    # includeOtherFields so settings are merged on top of the payload.
    if t.endswith(".set"):
        if not p.get("includeOtherFields"):
            problems.append(
                f"{name}: Set node drops the incoming item's fields "
                f"(includeOtherFields is false). Downstream nodes will not see "
                f"the Drive file name. Set includeOtherFields: true.")

    # A Sheets read that sits downstream of another multi-item read runs once
    # PER ITEM. With 5 Asset_Tasks rows, Style_Rules was queried 5 times and
    # returned 20 duplicated rows instead of 4. The verdict stayed correct
    # (the consumer dedups by layer_type) but every run wasted 4 extra Sheets
    # API calls. Lookup tables are constant for a run -> executeOnce.
    if t.endswith(".googleSheets") and p.get("operation") == "read":
        upstream = [
            src for src, v in d.get("connections", {}).items()
            for group in v.get("main", [])
            for c in group if c["node"] == name
        ]
        is_lookup = "rules" in name.lower() or "style" in name.lower()
        if is_lookup and not node.get("executeOnce"):
            problems.append(
                f"{name}: lookup-sheet read without executeOnce. It runs once "
                f"per incoming item from {upstream!r}, so a 5-row Asset_Tasks "
                f"makes it 5 Sheets calls and N x duplicated rows. Set "
                f"executeOnce: true.")

    # n8n Cloud offloads binary data to object storage, so $binary.<prop>.data
    # is undefined at runtime. JSON.stringify then DROPS the image_base64 key
    # entirely, serve.py answers 400 "image_base64 is required", the run turns
    # green (neverError: true) and silently routes to Rejected. Binary must be
    # converted by an explicit Code node using getBinaryDataBuffer.
    if t.endswith(".httpRequest"):
        blob = json.dumps(p, ensure_ascii=False)
        if "$binary" in blob:
            problems.append(
                f"{name}: body references $binary directly. On n8n Cloud that "
                f"is undefined, so image_base64 is dropped and the service "
                f"rejects the run. Convert with a Code node using "
                f"getBinaryDataBuffer and reference its json field instead.")

print(f"nodes: {len(nodes)}")

# 6) No secret may live in the workflow JSON.
#
# The pipeline token used to sit in plaintext in Config.pipelineToken, so anyone
# who could open or export the workflow could read it. It now belongs in a
# Bearer Auth credential and the JSON holds only a reference. Re-introducing a
# raw secret is easy to do by accident, so fail the build if one appears.
RAW = WF.read_text(encoding="utf-8")
if re.search(r"pipelineToken", RAW):
    problems.append(
        "workflow references pipelineToken. The token must live in an n8n "
        "Bearer Auth credential, not in Config.")

# a bearer token / long opaque secret pasted into a parameter
for name, node in nodes.items():
    blob = json.dumps(node.get("parameters", {}), ensure_ascii=False)
    m = re.search(r"[Bb]earer\s+([A-Za-z0-9_\-]{24,})", blob)
    if m:
        problems.append(
            f"{name}: contains a hard-coded bearer secret. Use a Bearer Auth "
            f"credential instead.")
    # n8n API tokens / long random strings assigned in a Set node
    if str(node.get("type", "")).endswith(".set"):
        for a in (node.get("parameters", {}).get("assignments", {}) or {}).get("assignments", []) or []:
            v = str(a.get("value", ""))
            if re.fullmatch(r"[A-Za-z0-9_\-]{32,}", v) and "token" in a.get("name", "").lower():
                problems.append(
                    f"{name}: field {a.get('name')!r} holds a raw secret. Move it "
                    f"to a credential.")

for p in problems:
    print("  PROBLEM:", p)
print("\nOK" if not problems else f"\n{len(problems)} problem(s)")
sys.exit(0 if not problems else 1)
