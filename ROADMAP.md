# Roadmap

Current version: **1.59** (userscript, five slots, feature-complete for
Tampermonkey).

---

## Now — real use

Nothing on the feature list is outstanding. What's missing is a week of
actually browsing the Points Shop with it and noting anything that causes a
hesitation or a second click. That list is worth more than any feature
proposed from the outside, and it should land **before** the port, which locks
in decisions that are annoying to revisit.

Also worth a deliberate regression pass, since fixes were verified
individually but never end-to-end:

- [x] Grab each of the five item types from the Points Shop
- [x] Grab a whole Game Profile bundle (should fill 5 slots in one press)
- [x] Grab from a user profile, and from a frameless profile (should stay empty)
- [x] Apply → Peek → Clear on both a static and an animated theme
- [x] Presets: save, apply, rename, drag-reorder, number keys
- [x] Export → Delete all → Import (should round-trip)
- [x] Cross-tab sync, both directions, store ↔ profile
- [x] Erase everything → reload → undo

### Regression pass findings (October 2026), to fix before the port

Decisions already made with the owner. Work through them in this order.

1. [x] **Bug: store Apply repaints the bundle preview.** A Game Profile
       bundle's preview is a steamcommunity.com page in an `<iframe>`, and the
       script runs inside it, so Apply on the store paints your try-on over the
       profile you're inspecting. Fix: add `@noframes`. The bundle grab
       fetches the iframe's URL itself and doesn't need the script running in
       there.
2. [x] **Apply only on your own profile.** On anyone else's profile the
       panel is grab-only, and says so ("Not your profile: grab only").
       Detect the viewer against the profile owner; measure how in
       `fixtures/clean/` (own vs other profiles) before relying on a marker.
       Optional Advanced setting "Apply on every profile", off by default.
       Steam's own item previews (`?previewprofile=1`) are grab-only too,
       even on your own profile ("Steam preview: grab only").
3. [x] **Allow duplicate presets.** Remove the "Already saved as X" block
       entirely; users delete extras by hand. Keep import dedupe (that's
       about not doubling a whole file).
4. [x] **Shared draft across tabs.** Grabbed-but-unapplied slot values
       become one draft in storage that every tab shows and updates, like
       presets. One draft, last write wins.
5. [x] **Bigger ✕ hit area** on slot rows, with clear space between it and
       Grab; clicking near it currently expands the row instead.
6. [x] **O key: latched peek.** Toggles between the try-on and the page's
       own look and stays put; P stays press-and-hold; Clear stays
       button-only. The owner isn't sure about this one. Ship it and see;
       the alternative on the table was C for Clear.
7. [x] **Tiled backgrounds render too zoomed in.** Fixed from the shop's D
       output (512×512 tile, `25% auto`, `repeat`); see "Tiled backgrounds"
       in the DOM notes. Still unverified on a real profile with one
       equipped: if it looks wrong there, get a saved HTML page of that
       profile (into `fixtures/raw/`, then run the sanitiser) before
       changing anything.

---

## Before any public release

- [x] **Confirm the name.** Settled on *Try-On for Steam Profiles*, tagline
      "Preview backgrounds, avatars, frames and themes before you buy".
      Checked October 2026 on AMO, Chrome Web Store, Greasy Fork and Edge
      Add-ons: no collision. Nearest neighbour is "Colorify - Steam
      Profiles" (Greasy Fork, ~14 installs), which recolours Steam to match
      a profile's theme. Not a name clash, but adjacent to the
      colourway-match idea below.
      Avoid "Preview", "Modifier", "Customizer", "Changer": all taken by
      tools in this space (Steam Profile Modifier, SteamProfilePreviewer,
      Steam Profile Changer). Keep "Steam" out of the first word.
- [x] **Pick the icon.** `icons/n-panel.svg` (avatar, accent picks,
      colourway strip; redrawn from a Gemini concept) is the master for 32px
      and up; `icons/n-panel-16.svg` is a pixel-aligned 16px variant without
      the accent circles. PNG exports: `icon-16/32/48/128.png`, plus
      `store-icon-128.png` (96px artwork in 16px transparent padding, per
      Chrome Web Store guidance).
- [x] **Revert `@name` to a stable string.** Done in 1.43: `@name` is
      "Try-On for Steam Profiles" and `@namespace` is the GitHub repo URL.
      Neither changes again; see "Versioning" in CLAUDE.md.

---

## Stage 2 — the extension port

Small, because everything site-specific is behind the slot registry and the
storage shim.

- [x] MV3 skeleton: `manifest.json`, `storage` permission, the two host
      matches, icons at 16/32/48/128. The content script is the userscript
      file itself. Written and statically checked; not yet loaded in Chrome.
- [x] Storage shim on `chrome.storage.local`, with a write tag so a tab
      doesn't react to its own writes (`onChanged` has no "remote" flag)
- [x] Cross-origin requests through `background.js`: content scripts are
      bound by the page's CORS, which `GM_xmlhttpRequest` never was
- [x] Load unpacked in Chrome and run the regression list above, plus:
      cross-tab sync with no repaint on the writing tab, bundle grab and
      game names through the service worker, Export/Import, clipboard.
      Done November 2026 on the packed zip (1.55–1.57), Errors page clean.
- [x] Pack script: `tools/pack-extension.ps1` zips `manifest.json` and
      exactly the files it references into `dist/`, and refuses if the
      three version strings disagree, a file is missing, or the tree is dirty
- [x] Toolbar icon toggles the panel. **Keep the in-page panel** — a popup
      closes the moment you click the page, which destroys the
      flick-between-presets workflow this is built around.
- [x] "Report a problem" button (Advanced): opens GitHub's new-issue form
      prefilled with version, browser, page kind, which detection strategy
      matched per slot, what's applied, and the profile or Points Shop
      diagnostics, with profile links, SteamIDs, login, display name and
      uploaded avatars scrubbed. Too long for the link: the diagnostics go to
      the clipboard. Nothing is sent; the user submits it or doesn't. This is
      the no-telemetry substitute for knowing when Steam changes their markup.
- [ ] Firefox variant: namespace shim + manifest tweak, same file.

Chromium stores (Edge, Brave, Opera, Vivaldi) take the same zip.
Safari is out of scope — needs a Mac, Xcode, and $99/year.

---

## Stage 3 — publishing

- [x] Repo, licence, README
- [x] **Make the repo public.** `@downloadURL`/`@updateURL` point at the raw
      file on `main`, so installs now update themselves: pushing a higher
      `@version` to `main` is a release.
- [x] Privacy policy: `PRIVACY.md`, linked from the README. Its GitHub page
      is the URL the stores get, so no Pages site is needed. Collects
      nothing; storage stays local; requests go to Steam only, with the
      user's own cookies, as Steam's pages do; "Report a problem" only opens
      a prefilled issue the user chooses to submit. Stays this short as long
      as the no-telemetry rule in CLAUDE.md holds.
- [x] Listing assets: text in `docs/store-listing.md` (summary,
      description, single purpose, permission justifications, data usage,
      URLs, shot list). Five 1280×800 screenshots and the 440×280 promo
      tile, all 24-bit PNG, kept out of git in `dist/screenshots/store/`.
- [x] Chrome Web Store: live with 1.59 (submitted 20 November 2026, public,
      auto-publish). https://chromewebstore.google.com/detail/dijfilkmihmjgfkminkebihmohoboljf
- [x] Edge Add-ons: live with 1.59 (submitted 20 November 2026).
      https://microsoftedge.microsoft.com/addons/detail/oilfdbdbkpkdmlpbobfijjedgiiicimb
- [ ] AMO (free): needs the Firefox variant above.
- [ ] Optionally Greasy Fork for the userscript itself. Free, no review queue,
      has a donation-link field. Publishing there doesn't expose anything
      publishing an extension wouldn't — both ship readable JS, and both
      stores ban obfuscation.

Donations are fine on both stores. Firefox has a built-in Contributions URL
field; Chrome has none, so link from the options page. **Never add affiliate
or referral links** — that's the policy landmine in this area, not donations.

---

## Known gaps, deliberately not fixed

- **Special Profile themes can't be linked to their game.** Steam puts the
  appid nowhere in the page for those. The workaround is renaming the preset.
- **Mini profile grabs the poster, not the clip,** when captured from the
  bundle dialog — the dialog only renders a still. Grabbing that item from its
  own shop page gets the animation.
- **No image uploads.** A local file needs a data URL to survive navigation,
  which costs ~2.7MB of the 10MB extension quota per photo. If added: images
  only, downscaled to 1920px and re-encoded, and `sanitizeUrl` widens to
  `data:image/*` specifically — never `data:` generally.

## Ideas not committed to

- Per-slot "grab only this" from a profile page (exists for the shop already)
- Widening avatar swapping beyond the profile header by URL identity
- A colourway-match hint: compare a background's dominant colours against a
  theme's variables and rank them. This is the original problem the project
  set out to solve, and it's the one feature nothing else does.
