# Security policy

## Reporting a vulnerability

Please don't report security problems in public issues or pull requests.

Report them privately through GitHub instead: open the repository's **Security** tab and choose **Report a vulnerability** (or go straight to https://github.com/s1mplyy/halftone/security/advisories/new). Include what you found, how to reproduce it, and which version or commit you tested.

You should get a first reply within a week. Once a fix is ready we'll publish it together with a security advisory, and credit you if you'd like.

## Supported versions

Security fixes go into the latest release of the web app (the `main` branch, deployed at https://photo-editor.hamzawi.dev/) and the latest published version of the `halftone-editor` npm package.

## Scope

Halftone runs entirely in the browser: images are opened and edited on your device and are never uploaded. Problems we especially want to hear about include crafted image or project files (PSD, TIFF, GIF, `.halftone` and others) that run code, hang or crash the tab, or read data they shouldn't, and anything in the service worker or the npm package that could be abused.
