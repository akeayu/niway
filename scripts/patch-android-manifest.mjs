import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const pluginSource = "native/android/MyfinKeyVaultPlugin.java";
const pluginTarget = "android/app/src/main/java/com/myfin/app/MyfinKeyVaultPlugin.java";
const smokePluginSource = "native/android/MyfinSmokeMarkerPlugin.java";
const smokePluginTarget = "android/app/src/main/java/com/myfin/app/MyfinSmokeMarkerPlugin.java";
const sessionPluginSource = "native/android/MyfinSessionVaultPlugin.java";
const sessionPluginTarget = "android/app/src/main/java/com/myfin/app/MyfinSessionVaultPlugin.java";
const ownerPluginSource = "native/android/MyfinOwnerVaultPlugin.java";
const ownerPluginTarget = "android/app/src/main/java/com/myfin/app/MyfinOwnerVaultPlugin.java";
await mkdir(dirname(pluginTarget), { recursive: true });
await copyFile(pluginSource, pluginTarget);
await copyFile(smokePluginSource, smokePluginTarget);
await copyFile(sessionPluginSource, sessionPluginTarget);
await copyFile(ownerPluginSource, ownerPluginTarget);

// Keep Android/Gradle dependency resolution resilient to a transient Maven Central
// endpoint issue while retaining Google Maven for Android-specific artifacts.
for (const gradleFile of ["android/build.gradle","android/settings.gradle"]) {
  let gradle = await readFile(gradleFile, "utf8");
  gradle = gradle.replace(/repositories\s*\{/g, match => match + "\n        maven { url 'https://repo1.maven.org/maven2' }\n        maven { url 'https://maven-central.storage-download.googleapis.com/maven2/' }");
  await writeFile(gradleFile, gradle);
}

const activityPath = "android/app/src/main/java/com/myfin/app/MainActivity.java";
let activity = await readFile(activityPath, "utf8");
const requiredRegistrations = [
  ["MyfinKeyVaultPlugin.class", "registerPlugin(MyfinKeyVaultPlugin.class);"],
  ["MyfinSmokeMarkerPlugin.class", "registerPlugin(MyfinSmokeMarkerPlugin.class);"],
  ["MyfinSessionVaultPlugin.class", "registerPlugin(MyfinSessionVaultPlugin.class);"],
  ["MyfinOwnerVaultPlugin.class", "registerPlugin(MyfinOwnerVaultPlugin.class);"]
];
const classPattern = /public class MainActivity extends BridgeActivity\s*\{/;
if (!classPattern.test(activity)) throw new Error("Capacitor MainActivity class declaration not found.");

const onCreatePattern = /public\s+void\s+onCreate\s*\([^)]*\)\s*\{/;
let onCreate = onCreatePattern.exec(activity);
if (!onCreate) {
  const generated = [
    "    @Override",
    "    public void onCreate(android.os.Bundle savedInstanceState) {",
    '        android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONCREATE");',
    ...requiredRegistrations.map(([, statement]) => "        " + statement),
    "        super.onCreate(savedInstanceState);",
    "    }"
  ].join("\n");
  activity = activity.replace(classPattern, match => match + "\n" + generated);
} else {
  const bodyStart = onCreate.index + onCreate[0].length;
  const insertions = [];
  if (!activity.includes("NATIVE_ACTIVITY_ONCREATE")) {
    insertions.push('        android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONCREATE");');
  }
  for (const [className, statement] of requiredRegistrations) {
    if (!activity.includes(className)) insertions.push("        " + statement);
  }
  if (insertions.length) {
    const superCall = /super\s*\.\s*onCreate\s*\([^)]*\)\s*;/;
    if (superCall.test(activity)) {
      activity = activity.replace(superCall, match => insertions.join("\n") + "\n        " + match);
    } else {
      activity = activity.slice(0, bodyStart) + "\n" + insertions.join("\n") + activity.slice(bodyStart);
    }
  }
}

// These markers are emitted by Android Activity callbacks directly, independently
// of Capacitor, WebView JavaScript, or plugin registration.
const lifecycle = [
  ["onStart", 'android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONSTART");'],
  ["onResume", 'android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONRESUME");'],
  ["onPause", 'android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONPAUSE");'],
  ["onStop", 'android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONSTOP");'],
  ["onDestroy", 'android.util.Log.i("MYFIN_ANDROID_SMOKE", "NATIVE_ACTIVITY_ONDESTROY");']
];
for (const [name, marker] of lifecycle) {
  const signature = new RegExp("public\\s+void\\s+" + name + "\\s*\\(");
  if (!signature.test(activity)) {
    // onPause is not an inactivity signal. Activity stops receive a five-minute
    // grace period; onStart/onResume cancel it when the app returns.
    const lifecycleCall = name === "onStop" || name === "onDestroy"
      ? "        MyfinOwnerVaultPlugin.scheduleLifecycleLock();\n"
      : name === "onStart" || name === "onResume"
        ? "        MyfinOwnerVaultPlugin.cancelLifecycleLock();\n" : "";
    const callback = "        super." + name + "();\n" + lifecycleCall + "        " + marker;
    const method = "    @Override\n    public void " + name + "() {\n" + callback + "\n    }";
    const classClose = activity.lastIndexOf("}");
    if (classClose < 0) throw new Error("MainActivity closing brace not found.");
    activity = activity.slice(0, classClose) + "\n" + method + "\n" + activity.slice(classClose);
  } else {
    const methodStart = signature.exec(activity);
    const openBrace = activity.indexOf("{", methodStart.index) + 1;
    const insertions = [];
    if (!activity.includes("NATIVE_ACTIVITY_" + name.toUpperCase())) insertions.push(marker);
    const methodEnd = activity.indexOf("}", openBrace);
    const methodBody = activity.slice(openBrace, methodEnd < 0 ? activity.length : methodEnd);
    if ((name === "onStop" || name === "onDestroy") &&
        !methodBody.includes("MyfinOwnerVaultPlugin.scheduleLifecycleLock();")) {
      insertions.push("MyfinOwnerVaultPlugin.scheduleLifecycleLock();");
    }
    if ((name === "onStart" || name === "onResume") &&
        !methodBody.includes("MyfinOwnerVaultPlugin.cancelLifecycleLock();")) {
      insertions.push("MyfinOwnerVaultPlugin.cancelLifecycleLock();");
    }
    if (insertions.length) activity = activity.slice(0, openBrace) + "\n        " + insertions.join("\n        ") + activity.slice(openBrace);
  }
}
await writeFile(activityPath, activity);
console.log("MYFIN generated MainActivity.java after patching:");
console.log(activity);
console.log("PASS: onCreate marker insertion is unconditional and plugin-registration independent.");

const appGradlePath = "android/app/build.gradle";
let appGradle = await readFile(appGradlePath, "utf8");
const localFirstBuildConfigField = 'buildConfigField "boolean", "MYFIN_LOCAL_FIRST", (!project.hasProperty("myfinLocalFirst") || project.property("myfinLocalFirst").toString().toBoolean()).toString()';
const deviceValidationSuffix = 'applicationIdSuffix project.hasProperty("myfinCiAcceptance") && project.property("myfinCiAcceptance").toString().toBoolean() ? ".ciacceptance" : (project.hasProperty("myfinDeviceValidation") && project.property("myfinDeviceValidation").toString().toBoolean() ? ".devicefix" : "")';
if (!/android\s*\{/.test(appGradle)) throw new Error("Android Gradle block not found.");
if (!appGradle.includes("buildFeatures { buildConfig true }")) {
  appGradle = appGradle.replace(/android\s*\{/, match => match + "\n    buildFeatures { buildConfig true }");
}
if (!/defaultConfig\s*\{/.test(appGradle)) throw new Error("Android defaultConfig block not found.");
if (/buildConfigField\s+"boolean",\s*"MYFIN_LOCAL_FIRST"/.test(appGradle)) {
  appGradle = appGradle.replace(/^[ \t]*buildConfigField\s+"boolean",\s*"MYFIN_LOCAL_FIRST".*$/m, "        " + localFirstBuildConfigField);
} else {
  appGradle = appGradle.replace(/defaultConfig\s*\{/, match => match + "\n        " + localFirstBuildConfigField);
}
if (!appGradle.includes("applicationIdSuffix")) {
  appGradle = appGradle.replace(/defaultConfig\s*\{/, match => match + "\n        " + deviceValidationSuffix);
}
const nativeDependencies = [
  "    implementation 'net.zetetic:sqlcipher-android:4.17.0@aar'",
  '    implementation "androidx.sqlite:sqlite:2.4.0"',
  '    implementation "androidx.biometric:biometric:1.1.0"'
];
const missingNativeDependencies = nativeDependencies.filter(line => !appGradle.includes(line));
if (missingNativeDependencies.length > 0) {
  if (!/dependencies\s*\{/.test(appGradle)) throw new Error("Android app dependencies block not found.");
  appGradle = appGradle.replace(/dependencies\s*\{/, match => match + "\n" + missingNativeDependencies.join("\n"));
  await writeFile(appGradlePath, appGradle);
}
await writeFile(appGradlePath, appGradle);

const manifestPath = "android/app/src/main/AndroidManifest.xml";
let manifest = await readFile(manifestPath, "utf8");
const application = manifest.match(/<application\b[^>]*>/s);
if (!application) throw new Error("Android application manifest tag not found.");
let tag = application[0];
function setAttribute(name, value) {
  const expression = new RegExp(name + '="[^"]*"');
  tag = expression.test(tag) ? tag.replace(expression, name + '="' + value + '"') : tag.replace(/>$/, " " + name + '="' + value + '">');
}
setAttribute("android:allowBackup", "false");
setAttribute("android:fullBackupContent", "false");
setAttribute("android:dataExtractionRules", "@xml/data_extraction_rules");
manifest = manifest.replace(application[0], tag);
await writeFile(manifestPath, manifest);

// Replace the generated Capacitor launcher artwork with the MYFIN shield mark.
const resRoot = "android/app/src/main/res";
const iconVector = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="256" android:viewportHeight="256">
  <path android:fillColor="#082B34" android:strokeColor="#18C8B0" android:strokeWidth="10" android:pathData="M128,12 L222,54 L222,128 C222,183 187,222 128,244 C69,222 34,183 34,128 L34,54 Z"/>
  <path android:fillColor="#16BDA8" android:pathData="M65,105 h21 v54 h-21 z M96,82 h21 v77 h-21 z M127,59 h21 v100 h-21 z"/>
  <path android:fillColor="#00000000" android:strokeColor="#F4C34E" android:strokeWidth="12" android:strokeLineCap="round" android:strokeLineJoin="round" android:pathData="M58,123 L112,88 L145,98 L194,48"/>
  <path android:fillColor="#00000000" android:strokeColor="#F4C34E" android:strokeWidth="12" android:strokeLineCap="round" android:pathData="M174,47 L201,40 L197,68"/>
  <path android:fillColor="#0C9F91" android:strokeColor="#8DF7E2" android:strokeWidth="3" android:pathData="M34,163 Q79,132 128,167 Q177,132 222,163 L222,181 Q174,157 128,195 Q82,157 34,181 Z"/>
  <path android:fillColor="#00000000" android:strokeColor="#F4C34E" android:strokeWidth="9" android:strokeLineCap="round" android:pathData="M97,188 V180 A31,31 0 0,1 159,180 V188"/>
  <path android:fillColor="#0A4C4D" android:strokeColor="#F4C34E" android:strokeWidth="6" android:pathData="M104,183 H152 A13,13 0 0,1 165,196 V218 A13,13 0 0,1 152,231 H104 A13,13 0 0,1 91,218 V196 A13,13 0 0,1 104,183 Z"/>
  <path android:fillColor="#F4C34E" android:pathData="M120,202 A8,8 0 1,0 136,202 A8,8 0 1,0 120,202 M125,208 H131 V218 H125 Z"/>
</vector>`;
const adaptiveIcon = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/myfin_launcher_background"/>
  <foreground android:drawable="@drawable/myfin_launcher_foreground"/>
</adaptive-icon>`;
const iconDirs = [
  [`${resRoot}/drawable/myfin_launcher_foreground.xml`, iconVector],
  [`${resRoot}/mipmap-anydpi/ic_launcher.xml`, iconVector],
  [`${resRoot}/mipmap-anydpi/ic_launcher_round.xml`, iconVector],
  [`${resRoot}/mipmap-anydpi-v26/ic_launcher.xml`, adaptiveIcon],
  [`${resRoot}/mipmap-anydpi-v26/ic_launcher_round.xml`, adaptiveIcon],
  [`${resRoot}/values/myfin_launcher_colors.xml`, `<?xml version="1.0" encoding="utf-8"?>
<resources><color name="myfin_launcher_background">#082B34</color></resources>`]
];
for (const [path, content] of iconDirs) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, content); }
manifest = manifest.replace(/<application\b[^>]*>/s, tag => {
  const set = (source, name, value) => {
    const pattern = new RegExp(name + '="[^"]*"');
    return pattern.test(source) ? source.replace(pattern, name + '="' + value + '"') : source.replace(/>$/, " " + name + '="' + value + '">');
  };
  return set(set(tag, "android:icon", "@mipmap/ic_launcher"), "android:roundIcon", "@mipmap/ic_launcher_round");
});
await writeFile(manifestPath, manifest);
console.log("MYFIN branded adaptive and legacy launcher icons installed.");
const rulesPath = "android/app/src/main/res/xml/data_extraction_rules.xml";
await mkdir(dirname(rulesPath), { recursive: true });
const rules = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<data-extraction-rules>',
  '  <cloud-backup>',
  '    <exclude domain="root" />',
  '    <exclude domain="database" />',
  '    <exclude domain="sharedpref" />',
  '    <exclude domain="external" />',
  '  </cloud-backup>',
  '  <device-transfer>',
  '    <exclude domain="root" />',
  '    <exclude domain="database" />',
  '    <exclude domain="sharedpref" />',
  '    <exclude domain="external" />',
  '  </device-transfer>',
  '</data-extraction-rules>',
  ''
].join('\n');
await writeFile(rulesPath, rules);
console.log("Android backup defaults disabled; explicit encrypted export/recovery remains a separate MYFIN feature.");
