# Daily Plan

A calm, zero-backend webpage for storing today's plan photo locally in your browser for **24 hours**, then **permanently deleting it automatically**.

## Highlights

- **Local-only storage**: Uses browser `IndexedDB` binary `Blob` storage (no server, no Base64 bloat, nothing uploaded anywhere).
- **4-layer 24-hour auto-deletion**:
  1. Read-time gate deletes expired photos before anything can render.
  2. Exact in-tab timer deletes live when 24 hours elapse.
  3. Wake sweeps re-check expiry on tab focus, visibility change, and page restore.
  4. Manual delete and multi-tab sync (`BroadcastChannel`) purge across all open tabs and revoke Object URLs immediately.
- **Smooth viewer**: Pinch-to-zoom, cursor-centered wheel zoom, double-tap/click zoom, drag-to-pan, 90° rotation (saved locally), and focus mode (`F`).
- **4 ways to add a photo**: Drag & drop anywhere, choose file, mobile direct camera capture, or paste a screenshot (`Ctrl+V` / `Cmd+V`).
- **Smart optimization**: Fixes EXIF rotation and downscales large camera photos (up to 2048 px WebP/JPEG) while leaving small crisp screenshots untouched.
- **Installable PWA**: Service Worker caches only the static app shell for instant offline launch (never user photos).

## Deploy to GitHub Pages

1. Create a GitHub repository (e.g., `dailyPlan`) and push the contents of this folder to the `main` branch.
2. Open **Settings → Pages** in your repository:
   - **Option A (fastest):** Under *Build and deployment*, choose **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
   - **Option B (GitHub Actions):** Select **GitHub Actions** as the source — the included `.github/workflows/pages.yml` deploys automatically on every push to `main`.
3. Open `https://<your-username>.github.io/<repo-name>/` and optionally use **Add to Home Screen** on mobile or install from your desktop browser bar.

## Privacy Note

Photos are stored per browser, per device, and per origin. Uploading a photo on your phone will not appear on your laptop. Static webpages cannot run code while the browser is completely closed, so any photo whose 24-hour window ended while closed is permanently deleted the moment you next reopen the page before it can be displayed.
