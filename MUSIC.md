# Music player

Open **Music** (🎵) in My Apps or go to `/music`. On your iPhone, open the deployed HTTPS page in Safari and use **Share → Add to Home Screen** for direct access.

## Connect Apple Music

1. In your Apple Developer account, create a Media Services identifier and key for MusicKit.
2. Use the key to sign an ES256 [Apple Music developer token](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens). Set the token’s origin claim to your deployed HTTPS origin and keep the signing key outside the project and web host.
3. Put the signed token in `AppleMusic:DeveloperToken` in `myforfeit/wwwroot/appsettings.json` during deployment. The app is static and serves this token to the browser. Replace it before it expires.
4. Open Music and tap **Connect Apple Music**. Sign in with the Apple Account linked to your Apple Music library and approve access. Full Apple Music playback requires an eligible subscription.

The page reads the cloud library exposed by Apple Music. To play a local MP3, choose **MP3 files** and select it from the iPhone’s Files picker. Files are available until you leave or reload the page and can be selected again.

Use **Tags** beside a song to edit its tags. Choose a tag or **All songs**, enter the number of songs, and tap **Shuffle & play**. The queue is created inside the player. Tags and playback speed are stored in the web app’s local browser data.
