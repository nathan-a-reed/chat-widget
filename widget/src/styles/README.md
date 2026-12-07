# Styles

`tokens/` and `base/` are copies of files in the `portfolio-site` design system (`src/design-system/`), unchanged, so the frame matches the site. Edit them there and copy them again; CHAT-27 replaces the copies with a shared package.

| Copied                            | From                                                |
| --------------------------------- | --------------------------------------------------- |
| `tokens/scale.css`                | `tokens/scale.css`                                  |
| `tokens/color-scheme.css`         | `tokens/color-scheme.css`                           |
| `tokens/palettes/graphite.css`    | `tokens/palettes/graphite.css`, the default palette |
| `base/reset.css`, `base/base.css` | `base/reset.css`, `base/base.css`                   |

Not copied: the Inter and JetBrains Mono font files, which would add about 90 KB to the frame (text falls back to `system-ui`), the other palettes, and `base/motion.css`, whose view transitions do not apply to a single-page frame.

`frame.css` is the frame's own page style. Components use CSS Modules and tokens only.
