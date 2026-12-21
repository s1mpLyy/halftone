# Roadmap

What we plan to work on in Halftone, in rough order. There are no dates, and the order can change with feedback. Each item links to an issue with the details; comment there if you want to help or need it sooner.

Three things stay the same whatever gets added: images never leave your device, there is no account, and the app works offline.

## Near term

Fixes and gaps in what is already there.

**Keyboard and screen readers**

- Enter on a focused Cancel button should cancel ([#11](https://github.com/s1mplyy/halftone/issues/11))
- Keep keyboard focus inside open dialogs ([#13](https://github.com/s1mplyy/halftone/issues/13))
- Use menus and the layer list from the keyboard ([#14](https://github.com/s1mplyy/halftone/issues/14))

**PSD files**

- Warn when a blend mode is not supported ([#15](https://github.com/s1mplyy/halftone/issues/15))
- Keep per-channel curves, and warn about per-channel levels ([#16](https://github.com/s1mplyy/halftone/issues/16))
- Keep Color Balance and Black & White adjustment layers ([#17](https://github.com/s1mplyy/halftone/issues/17))
- Open PSB (large document) files ([#18](https://github.com/s1mplyy/halftone/issues/18))

**Reliability**

- Correct the first History entry after 80 steps ([#20](https://github.com/s1mplyy/halftone/issues/20))
- Limit undo history by memory ([#21](https://github.com/s1mplyy/halftone/issues/21))
- Fix the flaky offline reload test ([#31](https://github.com/s1mplyy/halftone/issues/31))
- Run the browser tests in Firefox and WebKit ([#32](https://github.com/s1mplyy/halftone/issues/32))

## Next

The larger editing features we want first.

- Select several layers at once ([#23](https://github.com/s1mplyy/halftone/issues/23))
- Keep text and shapes editable when rotating or transforming ([#22](https://github.com/s1mplyy/halftone/issues/22))
- Text boxes with line wrapping ([#24](https://github.com/s1mplyy/halftone/issues/24))
- Blend modes, choke and spread for layer styles ([#19](https://github.com/s1mplyy/halftone/issues/19))
- Keep color profiles, resolution and photo metadata on export ([#28](https://github.com/s1mplyy/halftone/issues/28))

## Later

Bigger changes, or ones with open questions.

- Filters that stay editable ([#27](https://github.com/s1mplyy/halftone/issues/27))
- Mixed fonts, sizes and colors in one text layer ([#25](https://github.com/s1mplyy/halftone/issues/25))
- The missing blend modes ([#26](https://github.com/s1mplyy/halftone/issues/26))
- Compositing with WebGL2 ([#30](https://github.com/s1mplyy/halftone/issues/30))
- Open HEIC photos ([#29](https://github.com/s1mplyy/halftone/issues/29))

## Suggest something

Open an [issue](https://github.com/s1mplyy/halftone/issues) and describe what you are trying to do. If you would like to contribute, the [good first issues](https://github.com/s1mplyy/halftone/contribute) are small and say where to look in the code, and [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup.
