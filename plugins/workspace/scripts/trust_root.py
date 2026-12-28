"""Write or remove the workspace trust entry of a project root in the .claude.json of Claude Code.

Usage: python trust_root.py [<root>] [--remove]

A `claude --bg` launch checks the trust of its own cwd only, and a trusted parent
directory does not cover a nested git repository. The PM launches every worker from the
project root, so the root entry alone lets every `--worktree issue-<N>` launch pass; a
worktree path needs no entry. Claude Code on Windows keys a project by either slash
spelling, so both are written. <root> defaults to the cwd. It must be a directory, except
with --remove, which also removes the entry of a deleted root.

The file is the one Claude Code reads: $CLAUDE_CONFIG_DIR/.claude.json when
CLAUDE_CONFIG_DIR is set, and ~/.claude.json otherwise.

Without --remove: set `hasTrustDialogAccepted: true` on the root keys, creating each key
absent, and leave every other key untouched. With --remove: delete every key equal to or
under the root, both spellings, compared case-insensitively as Windows compares paths;
the probe uses it to clean its fixture. The file is replaced in one rename.
"""

# stdlib
import json
import os
import sys
import tempfile

CONFIG = os.path.join(
    os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~"), ".claude.json"
)


# --------------------------------------------------------------------------------------
# spellings: the keys a project root may carry in CONFIG
# --------------------------------------------------------------------------------------
def spellings(root):
    """Return the distinct key spellings of an absolute root path.

    Args:
        root: an absolute path.
    Returns:
        A list with the forward slash spelling first, then the native one when it differs.
    """
    native = os.path.normpath(root)
    forward = native.replace("\\", "/")
    return [forward] if forward == native else [forward, native]


# --------------------------------------------------------------------------------------
# under: whether a config key names the root itself or a path below it
# --------------------------------------------------------------------------------------
def under(key, root):
    """Compare a config key against a root, case-insensitively and in either slash.

    Args:
        key: one key of the projects map.
        root: the forward slash spelling of the root, without a trailing slash.
    Returns:
        True when the key equals the root or lies below it.
    """
    folded = key.replace("\\", "/").rstrip("/").lower()
    return folded == root.lower() or folded.startswith(root.lower() + "/")


# --------------------------------------------------------------------------------------
# save: replace the config file in one rename, so a reader never sees a partial file
# --------------------------------------------------------------------------------------
def save(config):
    """Write the config to a sibling temp file, flush it to disk, and rename it over CONFIG.

    Args:
        config: the parsed CONFIG content.
    """
    fd, tmp = tempfile.mkstemp(
        dir=os.path.dirname(CONFIG), prefix=".claude.json.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(config, handle, indent=2, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
    except BaseException:
        os.unlink(tmp)
        raise
    os.replace(tmp, CONFIG)


# --------------------------------------------------------------------------------------
# main: parse the arguments, then write or remove the root entries
# --------------------------------------------------------------------------------------
def main():
    args = [a for a in sys.argv[1:] if a != "--remove"]
    remove = len(args) != len(sys.argv) - 1
    if len(args) > 1:
        sys.exit("usage: python trust_root.py [<root>] [--remove]")
    root = os.path.abspath(args[0] if args else os.getcwd())
    if not remove and not os.path.isdir(root):
        sys.exit(f"trust_root: {root} is not a directory")
    if not os.path.isfile(CONFIG):
        sys.exit(f"trust_root: {CONFIG} is absent; run claude once first")

    with open(CONFIG, encoding="utf-8") as handle:
        config = json.load(handle)
    keys = spellings(root)

    if remove:
        projects = config.get("projects", {})
        gone = [k for k in projects if under(k, keys[0].rstrip("/"))]
        if not gone:
            print(f"trust_root: no key under {keys[0]}")
            return
        for k in gone:
            del projects[k]
        print(f"trust_root: removed {len(gone)} key(s) under {keys[0]}")
    else:
        projects = config.setdefault("projects", {})
        for k in keys:
            projects.setdefault(k, {})["hasTrustDialogAccepted"] = True
        print(f"trust_root: trusted {', '.join(keys)}")
    save(config)


if __name__ == "__main__":
    main()
