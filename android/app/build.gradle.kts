plugins {
    id("com.android.application")
}

// Version lives in BuildInfo.java.
val buildInfo = file("src/main/java/app/buddy/assistant/BuildInfo.java").readText()
val appVersionName = Regex("""VERSION = "([^"]+)"""").find(buildInfo)!!.groupValues[1]
val appVersionCode = Regex("""VERSION_CODE = (\d+)""").find(buildInfo)!!.groupValues[1].toInt()

android {
    // proot for the built-in Linux ships as native libraries and must be extracted to disk to run
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
    // The Java package stays Buddy's, so changes from upstream can still be merged.
    namespace = "app.buddy.assistant"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.eddie.assistant"
        minSdk = 30
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersionName
    }

    // Signing comes from the environment (install/build-android.sh); without it the release APK is unsigned.
    val keystore = System.getenv("EDDIE_KEYSTORE")
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("EDDIE_KEYSTORE_PASSWORD")
                keyAlias = "eddie"
                keyPassword = System.getenv("EDDIE_KEYSTORE_PASSWORD")
            }
        }
    }

    sourceSets {
        getByName("main") {
            // "screen" and "full" are the parts that control the phone; Buddy's store builds without them are not built here
            java.directories.addAll(listOf("src/screen/java", "src/full/java", "src/github/java", "src/eddie/java", "../third_party/jlatexmath/java"))
            res.directories.addAll(listOf("src/screen/res", "src/full/res", "src/eddie/res"))
            assets.directories.add("src/full/assets")
            // the PC app's views, built by desktop/build-phone.mjs
            assets.directories.add("src/eddie/assets")
        }
        // the debug and release manifests add what the phone-controlling parts need (see manifest merging)
        getByName("debug") {
            manifest.srcFile("src/full/AndroidManifest.xml")
        }
        getByName("release") {
            manifest.srcFile("src/full/AndroidManifest.xml")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            vcsInfo.include = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    buildFeatures {
        buildConfig = false
    }

    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
}
