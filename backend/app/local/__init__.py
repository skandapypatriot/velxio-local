"""Local, unlocked runtime layer for the self-hosted Velxio fork.

This package adds what the open-source tree intentionally leaves to the private
overlay: local SQLite project storage, a datasheet downloader/indexer, BYOK AI
proxy, runtime adapter detection, BOM export, extra MCP tools and the CLI /
single-port launcher used by the packaged ``velxio`` executable.

Everything here is local-first. Nothing in this package talks to velxio.dev.
"""
