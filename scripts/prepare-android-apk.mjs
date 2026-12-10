import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const pkgJavaDir = path.join(
  androidDir,
  'app',
  'src',
  'main',
  'java',
  'com',
  'segurancafamiliar',
  'app'
);
const resRawDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'raw');

function run(cmd) {
  console.log(`> ${cmd}`);
  execSync(cmd, { stdio: 'inherit', cwd: root });
}

if (!fs.existsSync(path.join(root, 'dist'))) {
  throw new Error('Pasta dist/ nao encontrada. Execute npm run build antes.');
}

if (!fs.existsSync(androidDir)) {
  run('npx cap add android');
}

// 1. Copy Kotlin sources and remove default Java MainActivity.java
fs.mkdirSync(pkgJavaDir, { recursive: true });
const javaMain = path.join(pkgJavaDir, 'MainActivity.java');
if (fs.existsSync(javaMain)) {
  fs.unlinkSync(javaMain);
}

for (const ktFile of [
  'MainActivity.kt',
  'LocationForegroundService.kt',
  'SocorroAlarmService.kt',
  'BackgroundAlertEngine.kt',
  'AlertPollReceiver.kt',
  'AlertCheckWorker.kt',
  'SosSmsReceiver.kt',
  'GeofenceReceiver.kt',
]) {
  fs.copyFileSync(
    path.join(root, 'android-native', ktFile),
    path.join(pkgJavaDir, ktFile)
  );
}

// 2. Copy offline distress siren audio to res/raw/socorro_alarme.wav
fs.mkdirSync(resRawDir, { recursive: true });
fs.copyFileSync(
  path.join(root, 'public', 'socorro-alarme.wav'),
  path.join(resRawDir, 'socorro_alarme.wav')
);

// 3. Configure Kotlin 1.9.25 (matching Capacitor 7 kotlin-bom) in android/build.gradle
const rootGradlePath = path.join(androidDir, 'build.gradle');
let rootGradle = fs.readFileSync(rootGradlePath, 'utf8');
if (!rootGradle.includes('kotlin_version')) {
  rootGradle = rootGradle.replace(
    /buildscript\s*\{/,
    `buildscript {\n    ext.kotlin_version = '1.9.25'`
  );
}
if (!rootGradle.includes('kotlin-gradle-plugin')) {
  rootGradle = rootGradle.replace(
    /dependencies\s*\{/,
    `dependencies {\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlin_version"`
  );
}
fs.writeFileSync(rootGradlePath, rootGradle, 'utf8');

// 4. Configure kotlin-android, matching Java 21 compileOptions + kotlinOptions, and play-services-location
const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
let appGradle = fs.readFileSync(appGradlePath, 'utf8');

if (!appGradle.includes('kotlin-android')) {
  appGradle = appGradle.replace(
    "apply plugin: 'com.android.application'",
    "apply plugin: 'com.android.application'\napply plugin: 'kotlin-android'"
  );
}

if (!appGradle.includes('compileOptions')) {
  appGradle = appGradle.replace(
    /android\s*\{/,
    `android {\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21\n    }\n    kotlinOptions {\n        jvmTarget = '21'\n    }`
  );
} else if (!appGradle.includes('kotlinOptions')) {
  const jvmTarget = appGradle.includes('VERSION_17') ? '17' : '21';
  appGradle = appGradle.replace(
    /android\s*\{/,
    `android {\n    kotlinOptions {\n        jvmTarget = '${jvmTarget}'\n    }`
  );
}

if (!appGradle.includes('play-services-location')) {
  appGradle = appGradle.replace(
    /dependencies\s*\{/,
    `dependencies {\n    implementation 'com.google.android.gms:play-services-location:21.3.0'\n    implementation 'androidx.browser:browser:1.8.0'\n    implementation 'androidx.work:work-runtime:2.9.1'\n    implementation "androidx.core:core-ktx:$androidxCoreVersion"`
  );
}

const buildNumber = Math.max(2, Number(process.env.GITHUB_RUN_NUMBER || 2));
if (/versionCode\s+\d+/.test(appGradle)) {
  appGradle = appGradle.replace(/versionCode\s+\d+/, `versionCode ${buildNumber}`);
}
if (/versionName\s+"[^"]*"/.test(appGradle)) {
  appGradle = appGradle.replace(/versionName\s+"[^"]*"/, `versionName "1.0.${buildNumber}"`);
}

fs.writeFileSync(appGradlePath, appGradle, 'utf8');

// 4b. Write bundled build metadata into res/values/sf_build_info.xml
const resValuesDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'values');
fs.mkdirSync(resValuesDir, { recursive: true });
const githubRepo = (process.env.GITHUB_REPOSITORY || '').trim();
const escapedRepo = githubRepo
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');
fs.writeFileSync(
  path.join(resValuesDir, 'sf_build_info.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="sf_bundled_version" translatable="false">${buildNumber}</string>
    <string name="sf_github_repo" translatable="false">${escapedRepo}</string>
</resources>
`,
  'utf8'
);

// 5. Merge permissions, lockscreen flags, services, and BootReceiver into Capacitor AndroidManifest.xml
const manifestPath = path.join(
  androidDir,
  'app',
  'src',
  'main',
  'AndroidManifest.xml'
);
let manifest = fs.readFileSync(manifestPath, 'utf8');

const requiredPermissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.WAKE_LOCK',
  'android.permission.VIBRATE',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.REQUEST_INSTALL_PACKAGES',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.SEND_SMS',
  'android.permission.RECEIVE_SMS',
];

const missingPerms = requiredPermissions
  .filter((perm) => !manifest.includes(`android:name="${perm}"`))
  .map((perm) => `    <uses-permission android:name="${perm}" />`)
  .join('\n');

const telephonyFeature = !manifest.includes('android.hardware.telephony')
  ? '    <uses-feature android:name="android.hardware.telephony" android:required="false" />\n'
  : '';

if (missingPerms || telephonyFeature) {
  manifest = manifest.replace(
    '<application',
    `${missingPerms ? `${missingPerms}\n` : ''}${telephonyFeature}\n    <application`
  );
}

if (!manifest.includes('android:showWhenLocked')) {
  manifest = manifest.replace(
    /<activity([\s\S]*?android:name="[^"]*MainActivity")/,
    '<activity\n            android:showWhenLocked="true"\n            android:turnScreenOn="true"$1'
  );
}

if (!manifest.includes('android:host="auth-return"')) {
  const authReturnFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.segurancafamiliar.app" android:host="auth-return" />
            </intent-filter>
        </activity>`;
  manifest = manifest.replace('</activity>', authReturnFilter);
}

if (!manifest.includes('LocationForegroundService')) {
  const nativeComponents = `
        <service
            android:name=".LocationForegroundService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="location|dataSync" />

        <service
            android:name=".SocorroAlarmService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="mediaPlayback" />

        <receiver
            android:name=".AlertPollReceiver"
            android:enabled="true"
            android:exported="false" />

        <receiver
            android:name=".BootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
    </application>`;
  manifest = manifest.replace('</application>', nativeComponents);
}

if (!manifest.includes('SosSmsReceiver')) {
  const smsReceiverBlock = `
        <receiver
            android:name=".SosSmsReceiver"
            android:enabled="true"
            android:exported="true"
            android:permission="android.permission.BROADCAST_SMS">
            <intent-filter android:priority="999">
                <action android:name="android.provider.Telephony.SMS_RECEIVED" />
            </intent-filter>
        </receiver>
    </application>`;
  manifest = manifest.replace('</application>', smsReceiverBlock);
}

if (!manifest.includes('GeofenceReceiver')) {
  const geofenceReceiverBlock = `
        <receiver
            android:name=".GeofenceReceiver"
            android:enabled="true"
            android:exported="false" />
    </application>`;
  manifest = manifest.replace('</application>', geofenceReceiverBlock);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');

// 6. Sync Capacitor web bundle and config
run('npx cap sync android');
console.log('Projeto Android configurado com sucesso!');
