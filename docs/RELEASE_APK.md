# Releasing the Android APK on GitHub

Stranger's Wisdom includes an automated GitHub Actions workflow (`.github/workflows/build-apk.yml`) that typechecks, builds the web bundle, syncs Capacitor Android (`npx cap sync android`), compiles the APK with Java 21 + Gradle, generates SHA-256 checksums, and publishes assets to **GitHub Releases**.

---

## 1. Enable GitHub Actions Release Permissions (One-Time)

In your GitHub repository:

1. Go to **Settings → Actions → General**.
2. Under **Workflow permissions**, select **Read and write permissions**.
3. Click **Save**.

Without this setting, `gh release create` cannot publish APKs to GitHub Releases (workflow artifacts will still be uploaded).

---

## 2. Configure Android Release Signing (Recommended)

A debug-signed `app-debug.apk` is always built for quick testing. To also publish a **signed `app-release.apk`** suitable for distribution and clean version upgrades:

### Generate a Release Keystore (locally, once)

```bash
keytool -genkeypair -v \
  -keystore strangers-wisdom-release.jks \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -alias strangers-wisdom
```

> Keep `strangers-wisdom-release.jks` backed up safely and **never commit it** to Git (`*.jks` and `*.keystore` are already gitignored).

### Base64-Encode the Keystore

- **macOS:**
  ```bash
  base64 -i strangers-wisdom-release.jks | pbcopy
  ```
- **Linux:**
  ```bash
  base64 -w 0 strangers-wisdom-release.jks
  ```
- **Windows (PowerShell):**
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("strangers-wisdom-release.jks")) | Set-Clipboard
  ```

### Add Repository Secrets

In GitHub go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret Name | Value |
| :--- | :--- |
| `ANDROID_KEYSTORE_BASE64` | Base64 string of your `.jks` / `.keystore` file |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (e.g. `strangers-wisdom`) |
| `ANDROID_KEY_PASSWORD` | Key password |

---

## 3. Publish an APK Release on GitHub

### Option A: Push a Version Tag (Recommended)

```bash
git tag v1.0.0
git push origin v1.0.0
```

This automatically:
- Sets `versionName` to `1.0.0` and `versionCode` to `10000` (semver `MAJOR * 10000 + MINOR * 100 + PATCH`).
- Publishes a GitHub Release titled **Stranger's Wisdom v1.0.0** marked **Latest**.
- Attaches `app-release.apk` (when signing secrets are set), `app-debug.apk`, and `SHA256SUMS.txt`.

### Option B: Trigger Manually from GitHub UI

1. Go to the **Actions** tab → **Build and Release Android APK**.
2. Click **Run workflow**.
3. Enter a tag in **Optional version tag** (e.g. `v1.0.0`), optionally toggle **pre-release**, and click **Run workflow**.

### Automatic `main` Branch Builds

Pushing to `main` automatically builds and uploads workflow artifacts and updates the rolling **`latest-apk`** pre-release without overwriting your latest stable `v*` release.

---

## 4. Building Locally (Android SDK + Java 21 Required)

```bash
npm run release:check
npm run android:build:debug
```

For a locally signed release APK:

```bash
npm run cap:sync
cd android && ./gradlew assembleRelease \
  -PversionCode=10000 \
  -PversionName=1.0.0 \
  -Pandroid.injected.signing.store.file=/path/to/strangers-wisdom-release.jks \
  -Pandroid.injected.signing.store.password=YOUR_STORE_PASS \
  -Pandroid.injected.signing.key.alias=strangers-wisdom \
  -Pandroid.injected.signing.key.password=YOUR_KEY_PASS
```
