#!/bin/bash
# بناء APK ديال دليل المحامي والكتاب بلا Gradle — aapt2 + javac + d8 + apksigner
set -e
cd "$(dirname "$0")"
TOOLS="$HOME/workspace/android-tools"
export JAVA_HOME="$TOOLS/jdk"
export PATH="$JAVA_HOME/bin:$PATH"
BT="$TOOLS/sdk/build-tools/34.0.0"
ANDROID_JAR="$TOOLS/sdk/platforms/android-34/android.jar"
OUT="$HOME/workspace/your_files/dalil-almohami-app"
mkdir -p build/classes "$OUT" ../public

# مفتاح التوقيع: كيتولد مرة وحدة وكيبقى محفوظ هنا (ما يتبدلش باش التحديثات تتثبت فوق القديمة)
if [ ! -f dalil.keystore ]; then
  PASS=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 24)
  echo "$PASS" > .keystore-pass && chmod 600 .keystore-pass
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore dalil.keystore -alias dalil \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=Dalil Almohami, O=Baron, C=MA" >/dev/null 2>&1
  echo "keystore created"
fi
PASS=$(cat .keystore-pass)

rm -rf build/res.zip build/base.apk build/classes/* build/dex
mkdir -p build/dex
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -o build/base.apk -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 22 --version-name 2.5.0 \
  build/res.zip
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 17 -target 17 -cp "$ANDROID_JAR" -d build/classes \
  $(find src -name "*.java")
"$BT/d8" --lib "$ANDROID_JAR" --min-api 24 --output build/dex \
  $(find build/classes -name '*.class')
cd build && cp base.apk unsigned.apk && zip -q unsigned.apk -j dex/classes.dex && cd ..
"$BT/zipalign" -f 4 build/unsigned.apk build/aligned.apk
"$BT/apksigner" sign --ks dalil.keystore --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "$OUT/dalil-almohami.apk" build/aligned.apk
cp "$OUT/dalil-almohami.apk" ../public/dalil-almohami.apk
"$BT/apksigner" verify --verbose "$OUT/dalil-almohami.apk" | head -4
"$BT/aapt2" dump badging "$OUT/dalil-almohami.apk" | head -6
ls -lh "$OUT/dalil-almohami.apk"
