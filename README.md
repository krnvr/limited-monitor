# Limited Monitor — Ready-to-push Repo

This repo is prepared to be pushed to GitHub and built on GitHub Actions to generate an Intel macOS DMG.

Flow:
1. Unzip this folder
2. `git init` & push to GitHub (main)
3. On GitHub, run the Actions workflow "Build macOS (Intel) DMG"
4. Download artifact (DMG) from Actions when complete

The Action will bundle the Python backend via PyInstaller so the DMG is self-contained.

