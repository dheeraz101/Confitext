# Confitext

<p align="center">
  <img src="assets/hero-banner.svg" alt="ConfiText for Obsidian — a local visual privacy layer that masks private note text without changing Markdown" width="100%">
</p>

<p align="center">
  <strong>A quieter screen for private writing.</strong><br>
  Confitext visually masks text in Obsidian without ever modifying your Markdown files.
</p>

<p align="center">
  <a href="https://github.com/dheeraz101/Confitext/releases/latest">
    <img src="https://img.shields.io/github/v/release/dheeraz101/Confitext?label=Install%20for%20Obsidian&color=007AFF" alt="Install the latest release">
  </a>
  <a href="manifest.json">
    <img src="https://img.shields.io/badge/Obsidian-1.13.1%2B-7c3aed.svg" alt="Requires Obsidian 1.13.1+">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-30a46c.svg" alt="MIT License">
  </a>
</p>

## Get started

1. Requires **Obsidian 1.13.1+**.
2. In Obsidian, open **Settings → Community plugins → Browse**.
3. Search for **Confitext**, install it, and enable it.
4. Open a note and configure masking behavior in **Settings → Confitext**.

For manual installation, download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/dheeraz101/Confitext/releases/latest) and place them in your vault's `.obsidian/plugins/confitext/` folder.

## What's new in 2.13

Confitext now offers optional fire and water typing highlights, a lightweight mobile glitch effect, and a graph preview for supported internal links.

Open **Settings → Confitext** to find the five categories.

- **Privacy** contains masking controls, Rule Studio and profiles.
- **Writing** contains typing effects, completion shimmer and appearance controls.
- **Navigation** enables graph transitions for rendered internal links.
- **Automation** contains automatic masking and privacy feedback.
- **Advanced** contains platform controls and detailed rules.

The new effects and graph transitions are off by default. Existing privacy settings and profiles carry forward. Rule packs can be exported by selecting the JSON and using your device’s copy command. Optional Style Settings integration adds controls for writing colors, timing and glow.

## Features

- **Writing effects:** Choose Fire, Water, Live fire, or Live water in Settings → Confitext → Writing. Live modes add rising embers or falling droplets to newly typed text. Battery Saver reduces particles and reduced-motion preferences suppress animation.
- **Optional fonts:** Locally installed [Hellbone](https://www.dafont.com/hellbone.font) and [Blue Soak](https://www.fontspace.com/blue-soak-font-f153572) are recognized when available. These fonts have separate licenses and are not included. Without them, Confitext uses the Obsidian text font.
- **Graph transitions:** Enable a short local graph preview for supported internal links under Navigation. Modified clicks and unsupported links retain Obsidian’s behavior.
- **Settings and export:** Privacy, Writing, Navigation, Automation, and Advanced organize existing controls. Select exported rule-pack JSON and use your device’s copy command. Optional Style Settings controls adjust visual effects.

- **Non-destructive visual masking:** Uses CodeMirror 6 replacement decorations and Reading View DOM spans so underlying `.md` files remain untouched and copy/paste always extracts clean Markdown.
- **Trigger rhythms:** Mask per word, per line, or per paragraph, with selection reveal, cursor-in-word reveal, and optional desktop/tablet hover peek.
- **Matrix & Glitch animations:** Choose *Matrix scramble*, *Cyber glitch*, or *Matrix + Glitch (combined)* transitions across 6 built-in glyph palettes plus custom Unicode sets and presets.
- **Special characters & formatting:** Optionally mask symbols/emojis (`Mask special characters`) and hide Markdown formatting markers and styling (`Hide Markdown formatting`) while actively masking—automatically restoring formatting when revealed, paused, or disabled.
- **Targeted words & Sensitive Data Shield:** Mask all words or restrict masking to globally remembered words, per-note frontmatter (`confitext-masked-words`), built-in PII/secret detectors (emails, API keys, payment cards, phones, IPv4), and custom regular expressions.
- **Privacy profiles & rule test bench:** Save and switch named masking configurations from Settings, cycle profiles, or use the searchable **Choose privacy profile** command. On Obsidian 1.16.2+, add the command to **Settings → Interface → Editor commands** for mobile keyboard access. Test sample text against current rules and see which terms would be masked and why.
- **Rule Studio & context profiles:** Manage global targets, sensitive detectors, custom regexes, active-note targets, and folder exclusions together. Profiles can auto-apply by folder or a note’s `confitext-profile` frontmatter field; export and import them as JSON rule packs.
- **In-note rule explanations:** Run **Explain masking at cursor or selection** from the command palette to see which active rule matches the selected text or word under the cursor.
- **Panic Conceal & Quick Controls:** Instant full-screen conceal (`Panic hide`) blurs editor/keyboard focus on Android & desktop, locks out caret/line un-masking until resumed, and is accessible via command palette, hotkey, status bar, or long-pressing the mobile ribbon icon.
- **Properties, Print, Canvas & Embeds:** Conceals native Obsidian Properties (`.metadata-container`), protects print/PDF exports (`@media print`), and syncs across Canvas cards, transcluded embeds, Live Preview tables, and popout windows.
- **Auto-masking & Exclusions:** Idle timer, window-blur, multi-monitor edge blur, app-switch (`visibilitychange`/`pagehide`) protection, folder exclusions, and `confitext: false` frontmatter rules.
- **Native Obsidian Settings & Style Settings:** 100% native searchable Obsidian settings with sub-pages, plus full **Obsidian Style Settings** plugin support (`Cyber Cyan`, `Amber CRT`, `Stealth Monochrome`, `Violet Neon`, `Paper & Ink` presets and color/blur/typography/glitch variables).

## Privacy

Confitext runs 100% locally with zero network requests and zero telemetry. It is a visual shoulder-surfing deterrent, not cryptographic encryption; it does not protect note files on disk, backups, or content outside Obsidian.

## Documentation

- [Website & live playground](https://dheeraz101.github.io/Confitext/)
- [User guide](https://dheeraz101.github.io/Confitext/docs.html)
- [Architecture & technical design](docs/ARCHITECTURE.md)
- [Testing guide](docs/TESTING.md)
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md)
- [Privacy policy](PRIVACY.md) · [Terms of use](TERMS.md)
- [Contributing](CONTRIBUTING.md) · [License](LICENSE)
