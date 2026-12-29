# From camera to listing

**Capture** is an optional phone companion to the [local editor](v1-readiness.md). It groups one item's photos into a single file. No account, marketplace connection or automatic sync is involved on the phone.

## Photograph a batch of gear

1. Open Capture and choose **Take photo** or **Choose photos**. Start with a clear full view. Include the back, accessories and wear. Keep serial numbers and private details out of frame. Use your own photos.
2. Set the cover, remove unwanted shots and enter a short item name. **Undo** restores the last removal until you remove or add another photo or clear the item. Capture holds this work in memory. Closing or reloading the tab can lose it. For irreplaceable shots, take them with the phone's Camera app first.
3. **Create photo pack**, then **Share photo pack** if available or **Save photo pack**. Send the .lsphotos file to your computer via AirDrop or your preferred file transfer. Check the file arrived before **Next item**. File sharing support varies. If the share sheet refuses this file type, save it to Files first.
4. In the signed-in desktop editor choose **New listing** → **Open photo pack**. Review the suggested title and photos, pick your marketplaces, and complete the required fields. The first selected photo becomes the initial cover. Opening a file does not save a listing. Saving creates the listing first and then uploads the selected photos privately in sequence.
5. Keep the pack until you have checked the saved gallery. For additional photos open another pack in the saved listing. There, no photo is selected automatically. The title stays unchanged.

### If something interrupts a save

- If creating the listing is unconfirmed, check Inventory before trying again. A lost response can leave a saved listing.
- After a confirmed create, use **Review saved photos**. Compare the gallery with the pack. Open the pack in the existing listing, select only missing shots and choose **Upload selected photos**. Check the gallery even if you stopped uploads. A photo already saving can still finish. Separate uploads can duplicate photos.
- The desktop deselects JPEG, PNG and WebP files whose previews fail. If a browser cannot decode HEIC it may show a placeholder and still allow selection for conversion. A file signature does not prove full image validity. Existing conversion, final validation and gallery limits still apply.

## Privacy and limits

Each pack accepts 1–10 photos, up to 10 MiB each and 50 MiB total. Supported inputs include JPEG, PNG, WebP and HEIC/HEIF. The label is up to 80 UTF-16 code units. Pack v1 holds a short bounded header and original bytes, without source file paths. Its name includes part of the label. This is an **unencrypted file** and can contain GPS and camera metadata. Transfer only to trusted devices and check where your phone saves files. Some folders sync to cloud accounts.

The phone page sends no listing or photo data to a server. Its offline cache contains only the named static assets. The desktop treats a pack as untrusted input. It checks lengths, header structure and photo signatures before selection, assigns local names and uses the existing authenticated photo flow on save. There is no new public upload target, marketplace action or server-side pack parser.

## Installation and release

For development, open `/capture/index.html` in the local app. A computer's loopback address is not reachable from a phone. Do not expose the editor to the network. A phone installation requires a trusted HTTPS origin for the static files and separate deployment approval.

- iPhone Safari → Share → Add to Home Screen → Open as Web App if shown → Add.
- Android Chrome → menu → Install app or Add to Home screen.
- Open the installed app once while online and wait for **Offline ready**. Browsers can evict cached assets. Test a cold offline launch before relying on it.

To prepare a static-only release, run `node scripts/export-capture.mjs /path/to/new-directory` with a new destination. Accept only exit 0. Serve only its nine files on a dedicated origin with correct JavaScript and manifest MIME types. Use the explicit `/index.html` path without redirects. Never include the repo, editor, credentials, photos or packs. Bump the cache version in `public/capture/sw.js` with every shell release. Existing windows finish on their installed version.

The proposed no-cost option is [Cloudflare static assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) on the Free plan with no Worker script, database, analytics or storage bindings. Use [HTML handling set to none](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/) to keep the exact entry URL. Recheck the plan, paths and privacy settings before any publication. No hosting is provisioned by this code.

## Verification

Run `npx vitest run capturePacket captureShell CaptureImport CaptureSave` and `npm run test:e2e -- capture.spec.ts` with the repository's isolated test settings. Run `npm run check` for full validation. Test the real device separately with non-sensitive photos, including installation, camera permissions, HEIC preview, app switching, AirDrop or Files, and importing after a cold offline launch.
