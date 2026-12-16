plugins {
    id("com.android.application")
}

// The address the app opens. Fleetyard's /tv signs the TV in as a screen, then opens the
// machine's Wheelhouse at /tv. Another gateway: ./gradlew assembleRelease -Pwheelhouse.url=https://gw.example.net/tv
val startUrl = providers.gradleProperty("wheelhouse.url").getOrElse("https://fleetyard.io/tv")

// A release key, when one is given (WHTV_KEYSTORE and its passwords); otherwise the release APK
// is signed with the debug key in this folder, which is public: fine for sideloading on your own TV,
// never for the Play Store.
val releaseKeystore = providers.environmentVariable("WHTV_KEYSTORE").orNull

android {
    namespace = "io.github.chrisjowen.wheelhouse.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.chrisjowen.wheelhouse.tv"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "START_URL", "\"$startUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        getByName("debug") {
            // Checked in so every build, on any machine or in CI, installs over the last one.
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = providers.environmentVariable("WHTV_KEYSTORE_PASSWORD").get()
                keyAlias = providers.environmentVariable("WHTV_KEY_ALIAS").get()
                keyPassword = providers.environmentVariable("WHTV_KEY_PASSWORD").get()
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // Lets a debug build open a Wheelhouse on plain http (an emulator, a laptop on the LAN).
            manifestPlaceholders["cleartext"] = "true"
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName(if (releaseKeystore != null) "release" else "debug")
            manifestPlaceholders["cleartext"] = "false"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
}
