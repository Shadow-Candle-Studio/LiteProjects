# CoinDuel — Google Play Release Guide

Target app identity:
- **App Name:** `CoinDuel`
- **Package Name (Application ID):** `com.shadowcandle.coinduel` *(permanent after first Play upload)*
- **Monetization:** Free, no ads, no IAP
- **Orientation:** Landscape

---

## 1. Install the Android Toolchain (Windows)

This PC does not have Android Studio, JDK 17, or the Android NDK installed yet.

1. **Install JDK 17** (required by Cocos Creator 3.8.8 / AGP 8+):
   - Download **Eclipse Temurin JDK 17** (Windows x64 `.msi`) and enable *"Set `JAVA_HOME` variable"* during install.
2. **Install Android Studio** (latest stable):
   - Open **Settings → Languages & Frameworks → Android SDK**:
     - **SDK Platforms:** install **Android 16 (API 36)** *(required by Google Play for all new apps since Aug 31, 2026)*.
     - **SDK Tools:** check **Show Package Details**, then install:
       - **Android SDK Build-Tools** (36.x)
       - **NDK (Side by side)** → **r28c** (or latest r28+, required for Google Play's **16 KB page-size** native library requirement)
       - **CMake** (3.22+)
       - **Android SDK Command-line Tools (latest)**
3. **Wire paths into Cocos Creator 3.8.8**:
   - Open `CoinDuel2D/` in Cocos Creator → **Preferences → External Programs (Native Develop)**:
     - **Android SDK:** `C:\Users\<you>\AppData\Local\Android\Sdk`
     - **Android NDK:** `C:\Users\<you>\AppData\Local\Android\Sdk\ndk\28.x.xxxxx`

---

## 2. Create Your Release Keystore (Keep Safe!)

Never lose this file — Google Play requires the same upload key for every future update.

```powershell
keytool -genkey -v -keystore coinduel-upload.jks -alias coinduel -keyalg RSA -keysize 2048 -validity 10000
```

Store `coinduel-upload.jks` and its passwords **outside** the git repository (e.g. a password manager + offline backup).

---

## 3. Build the Android App Bundle (`.aab`) in Cocos Creator

1. Push the latest `cdn/` files (`cdn/ladder.json`, `cdn/manifest.json`) to `Shadow-Candle-Studio/LiteProjects@main` so remote sync matches the bundled build.
2. In Cocos Creator: **Project → Build → New Build Task**:
   - **Platform:** `Android`
   - **Game Name:** `CoinDuel`
   - **Start Scene:** `db://assets/Scenes/main.scene`
   - **Package Name:** `com.shadowcandle.coinduel`
   - **Version Name:** `1.0.0`, **Version Code:** `1`
   - **Target API Level:** `android-36` (API 36)
   - **ABI:** check **`arm64-v8a`** (required) and optionally `armeabi-v7a`
   - **Screen Orientation:** **Landscape** (`landscapeLeft` + `landscapeRight`)
   - **Debug:** **OFF** *(this enables `JuiceKit.quietConsole()` and `JuiceKit.stripDebugOverlays()` automatically)*
   - **Google Play App Bundle (`.aab`):** **ON**
   - **Keystore:** select `coinduel-upload.jks`, alias `coinduel`, enter passwords.
3. Click **Build**.
4. **Enable Native Vibration Permission** (one-time in the generated Android project):
   - Open `CoinDuel2D/native/engine/android/app/AndroidManifest.xml` (or `build/android/proj/app/AndroidManifest.xml`) and confirm it includes:
     ```xml
     <uses-permission android:name="android.permission.VIBRATE" />
     ```
5. Click **Make** in Cocos Creator (or open `build/android/proj` in Android Studio → **Build → Generate Signed Bundle / APK → Android App Bundle**).
   - Output: `build/android/proj/build/CoinDuel/outputs/bundle/release/CoinDuel-release.aab`

---

## 4. Google Play Console Setup

### Privacy Policy
- Host [`docs/privacy.html`](privacy.html) (e.g. on GitHub Pages at `https://meyyds34555343.github.io/LiteProjects/privacy.html` or your studio domain) and paste that URL in **App content → Privacy policy**.

### Data Safety Form
- *"Does your app collect or share any of the required user data types?"* → **No**
  *(Free, no ads, no IAP, no analytics/crash SDKs, saves stay local on device, CDN sync is read-only.)*

### Content Rating (IARC)
- Complete the short questionnaire (no violence, no gambling, no user-generated sharing/chat, no IAP) → should rate **Everyone / PEGI 3**.

### Store Graphics Needed
- **App icon:** `512 × 512` PNG (32-bit, no transparency, full-bleed)
- **Feature graphic:** `1024 × 500` PNG/JPEG (no transparency)
- **Phone screenshots:** at least 2 landscape screenshots (`1280 × 720` or `1920 × 1080`) showing Campaign play, Ladder UNO mode, and the Meme Codex.

### Store Listing Copy (Ready to Paste)

- **Short description (EN, ≤ 80 chars):**
  > Flick meme coins, chain combos, dodge traps, and smash the final coin to win!
- **Short description (ZH):**
  > 弹射魔性表情包硬币，精准连击、躲避机关，终结最后一击！
- **Full description (EN):**
  > **CoinDuel** is a snappy, tactile 2D coin-flicking game built for quick mobile sessions.
  >
  > - **20-Stage Campaign:** Pull back, aim off walls, and clear the board one clean hit at a time. Master Freeze, Flash-Step, Decoy, Knockback, and Magnet coins — tap to rewind any miss instantly!
  > - **Ladder Mode (vs AI):** UNO-style color-or-meme matching on a shared board with static walls, mud traps, and limited Pass tokens. Hit the very last coin to trigger a K.O. finisher, climb tiers (Bronze → Diamond), and grow your win streak.
  > - **Meme Codex:** Unlock and collect funny meme coins as you clear stages and climb the ladder, each with its own voice and flair.
  > - **100% Free & Offline-Friendly:** No ads, no paywalls, and playable offline anytime.

---

## 5. Pre-Submit QA Checklist (Test on a Real Android Phone)

- [ ] Install a release `.apk` (or Play Internal Testing track) on a real Android phone.
- [ ] **Landscape & Notch:** HUD buttons (Back, Music, Vibration) and Ladder Pass button clear camera cutouts and navigation bars.
- [ ] **Android Back Button / Gesture:**
  - Main menu: 1st Back shows *"Press back again to exit"*, 2nd Back within 2 s exits cleanly.
  - Main menu with Codex open: Back closes Codex.
  - Stage select: Back returns to Main menu.
  - In-game: Back opens quit confirmation; Back again cancels it.
- [ ] **Background / Phone Call:** Switch away mid-drag and mid-Ladder turn → drag cancels cleanly, Ladder timer pauses while backgrounded, audio pauses and resumes on return.
- [ ] **Haptics & Shake:** Coin flicks, hits, wall bounces, and Last-Coin K.O. Finisher vibrate and shake; tapping the `📳` HUD button disables vibration and persists across restarts.
- [ ] **Offline Mode:** Turn on Airplane Mode → app launches cleanly with no error banners; both Campaign and Ladder work from bundled assets.
- [ ] **Release Hygiene:** No FPS stats overlay, no DebugPanel, no dev hotkeys.
