# From camera to listing

**Capture** groups one item's photos into a single `.lsphotos` file. Send it by AirDrop or Files, or [set up private Wi-Fi](#set-up-private-wi-fi) to send several items to your Mac with one QR scan. The phone needs no account. You control when each item leaves the phone.

**Saving photos still uses cloud storage.** Receiving or opening a pack only prepares it for review. When you save a listing with photos, the [local editor](v1-readiness.md) creates the listing and then uploads the selected photos to Vercel Private Blob. [Permanent photo storage on the Mac](mac-photo-storage.md) is a proposal.

## Photograph a batch of gear

1. **Open Capture.** For AirDrop or Files, use [standalone Capture](#installation-and-release). For Wi-Fi, sign in on your Mac and choose **New listing → Connect phone**. Scan the private QR with your phone's camera within two minutes. Wait for **Paired with Mac** and keep the **Phone inbox** open on the Mac while sending.
2. **Take photo** or **Choose photos**. Start with a clear full view. Include the back, accessories and wear. Keep serial numbers and private details out of frame. Use your own photos. For irreplaceable shots, use the phone's Camera app first. Capture holds work in memory and can lose it on reload.
3. Set the cover, remove unwanted shots and enter a short item name. **Undo** restores the last removal until you remove or add another photo or clear the item.
4. **Transfer one item at a time.** Check that it arrived and keep a copy before confirming **Next item**.
   - **Wi-Fi** — Tap **Send to Mac**. **Received on Mac** means the pack is in the temporary inbox for review. On the Mac, **Save file** downloads a copy. **Next item** keeps the phone paired. When done sending, choose **Stop receiving**, then **Open** beside an item. Return to **New listing** for the others.
   - **AirDrop or Files** — Choose **Create photo pack**, then **Share photo pack** or **Save photo pack**. If sharing is unavailable, save to Files first. Transfer the file and choose **New listing → Open photo pack** on the signed-in computer.
5. Review the suggested title and photos, pick your marketplaces and complete the required fields. The first selected photo becomes the initial cover. Keep the pack until you check the saved gallery. For additional photos, open another pack in the saved listing. Its title stays unchanged and no photo is selected automatically.

### If a transfer is uncertain

**No Capture page on your phone?** Select original photos in Photos, tap **Share → AirDrop** and choose your Mac. Save a listing in the editor and use **Upload photos** to add the files. This route skips photo packs and needs no certificate or installed web app. Saving photos still uses cloud storage.

Check the Mac's inbox before using AirDrop or Files to avoid a duplicate. Capture keeps **Save photo pack** available and never retries automatically. If pairing fails, use **Stop receiving** and reconnect for a fresh QR after saving and removing any remaining packs. Never bypass a certificate warning.

The QR works once for one phone. The Mac holds up to **10 packs per session** and **150 MiB at a time** in memory. Receiving stops after two minutes without an inbox check, or when you choose **Stop receiving**. Only the original signed-in session can access remaining packs. Saving an opened inbox item also checks that the sign-in has not changed. They expire **30 minutes after pairing**, and restarting the app or choosing **Remove** can discard them sooner. Keep a separate copy.

### If something interrupts a save

- If creating the listing is unconfirmed, check Inventory before trying again. A lost response can leave a saved listing.
- After a confirmed create, use **Review saved photos**. Compare the gallery with the pack. Open the pack in the existing listing, select only missing shots and choose **Upload selected photos**. Check the gallery even if you stopped uploads. A photo already saving can still finish. Separate uploads can duplicate photos.
- The desktop deselects JPEG, PNG and WebP files whose previews fail. If a browser cannot decode HEIC it may show a placeholder and still allow selection for conversion. A file signature does not prove full image validity. Existing conversion, final validation and gallery limits still apply.

## Privacy and limits

Each pack accepts 1–10 photos, up to 10 MiB each and 50 MiB total. Supported inputs include JPEG, PNG, WebP and HEIC/HEIF. The label is up to 80 UTF-16 code units. Pack v1 holds a short bounded header and original bytes, without source file paths. Phone downloads can include part of the label in the filename. This is an **unencrypted file** and can contain GPS and camera metadata. Transfer only to trusted devices and check where you save files. Some folders sync to cloud accounts.

Standalone Capture sends no photos to a server. Its offline cache contains only the app files. The QR page skips offline installation and sends the name and original photos directly to the Mac over HTTPS, without a third-party relay or marketplace action. The phone cannot read the inbox or access the editor. The receiver and editor check pack lengths, structure and photo signatures before accepting a pack.

## Set up private Wi-Fi

Wi-Fi transfer is **off by default**. The Mac serves the QR page directly, so no public hosting is needed. AirDrop and Files need none of this setup.

1. Follow the [local development and sign-in setup](../README.md#development). Use a single local app process. Keep the editor and `BETTER_AUTH_URL` on the exact same loopback origin, such as `http://127.0.0.1:3000`. Put both devices on the same trusted private IPv4 subnet.
2. Use an HTTPS server certificate the phone trusts, for example from your own private certificate authority. Its **IP subject alternative name (SAN)** must match the Mac's current private IPv4 address. Use a non-CA certificate valid now and for more than 32 minutes. If the address changes, check both the certificate and configuration.
3. Put `cert.pem` and its matching private `key.pem` in a private, unsynced directory outside the project. Use regular files up to 64 KiB each, without symlinks. The account running the app must own the directory (mode `700`) and key (mode `600`). Never copy the private key to the phone or commit it.
4. Add these settings to the Mac's ignored `.env.local`, replacing the examples with the actual address and absolute directory path. Restart the local app. Remove both settings and restart to disable Wi-Fi transfer.

```dotenv
LISTING_STUDIO_PHONE_IP=192.168.1.25
LISTING_STUDIO_PHONE_TLS=/Users/yourname/.listing-studio/phone
```

**Connect phone** starts a separate HTTPS receiver on a temporary port bound to that address. Use a private address in `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`. Keep the QR private and avoid screenshots. Never expose the editor, forward ports or use a public tunnel. If the network blocks device-to-device connections or the phone cannot verify the certificate, use AirDrop or Files.

## Installation and release

These steps apply only to standalone Capture. For development, open `/capture/index.html` in the local app. A computer's loopback address is not reachable from a phone. Do not expose the editor to the network. A phone installation requires a trusted HTTPS origin for the static files and separate deployment approval.

- iPhone Safari → Share → Add to Home Screen → Open as Web App if shown → Add.
- Android Chrome → menu → Install app or Add to Home screen.
- Open the installed app once while online and wait for **Offline ready**. Browsers can evict cached assets. Test a cold offline launch before relying on it.

To prepare a static-only release, run `node scripts/export-capture.mjs /path/to/new-directory` with a new destination. Accept only exit 0. Serve only its nine files on a dedicated origin with correct JavaScript and manifest MIME types. Use the explicit `/index.html` path without redirects. Never include the repo, editor, credentials, photos or packs. Bump the cache version in `public/capture/sw.js` with every shell release. Existing windows finish on their installed version.

The proposed no-cost option is [Cloudflare static assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) on the Free plan with no Worker script, database, analytics or storage bindings. Use [HTML handling set to none](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/) to keep the exact entry URL. Recheck the plan, paths and privacy settings before any publication. No hosting is provisioned by this code.

## Verification

Run `npx vitest run src/infrastructure/capture src/app/api/listings/capture capturePacket captureShell CaptureImport CaptureSave PhoneInbox` and `npm run test:e2e -- capture.spec.ts phone.spec.ts` with the repository's [isolated test settings](../README.md#validation). Run `npm run check` for full validation. Test the real device separately with non-sensitive photos. Check pairing, two items in one session, stopping, backup, camera permissions, HEIC preview, app switching, AirDrop or Files and importing after a cold offline launch.
