import groovy.json.JsonSlurper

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

// Eddie's app icon in every look (shape, colour, eyes): one launcher alias each, and the app enables the chosen one.
// The shapes come from shared/avatar.ts by way of eddie-icons.json (scripts/gen-figure.mjs).
abstract class EddieIcons : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val spec: RegularFileProperty

    @get:OutputDirectory
    abstract val res: DirectoryProperty

    @get:OutputFile
    abstract val manifest: RegularFileProperty

    @Suppress("UNCHECKED_CAST")
    @TaskAction
    fun generate() {
        val data = JsonSlurper().parse(spec.get().asFile) as Map<String, Any>
        val shapes = data["shapes"] as List<Map<String, String>>
        val eyes = data["eyes"] as List<Map<String, Any>>
        val colors = data["colors"] as List<Map<String, String>>
        val standard = data["default"] as Map<String, Any>
        val out = res.get().asFile
        out.deleteRecursively()
        val drawables = File(out, "drawable").apply { mkdirs() }
        val mipmaps = File(out, "mipmap-anydpi").apply { mkdirs() }
        val android = "http://schemas.android.com/apk/res/android"
        val head = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
        fun vector(inner: String) = head +
            "<vector xmlns:android=\"$android\" xmlns:aapt=\"http://schemas.android.com/aapt\"\n" +
            "    android:width=\"108dp\" android:height=\"108dp\" android:viewportWidth=\"108\" android:viewportHeight=\"108\">\n" +
            "<group android:scaleX=\"0.62\" android:scaleY=\"0.62\" android:translateX=\"23\" android:translateY=\"23\">\n" +
            inner + "</group>\n</vector>\n"
        val aliases = StringBuilder()
        for (shape in shapes) for (eye in eyes) {
            val mono = "eddie_mono_${shape["id"]}_${eye["id"]}"
            File(drawables, "$mono.xml").writeText(
                vector("<path android:fillType=\"evenOdd\" android:fillColor=\"#FFFFFFFF\" android:pathData=\"${shape["d"]}${eye["holes"]}\" />\n"),
            )
            val parts = (eye["parts"] as List<Map<String, String>>).joinToString("") {
                "<path android:fillColor=\"${it["color"]}\" android:pathData=\"${it["d"]}\" />\n"
            }
            colors.forEachIndexed { c, color ->
                val name = "eddie_${shape["id"]}_c${c}_${eye["id"]}"
                val body = "<path android:pathData=\"${shape["d"]}\">\n<aapt:attr name=\"android:fillColor\">\n" +
                    "<gradient android:type=\"radial\" android:centerX=\"32\" android:centerY=\"26\" android:gradientRadius=\"78\">\n" +
                    "<item android:offset=\"0\" android:color=\"${color["light"]}\" />\n" +
                    "<item android:offset=\"0.55\" android:color=\"${color["base"]}\" />\n" +
                    "<item android:offset=\"1\" android:color=\"${color["dark"]}\" />\n" +
                    "</gradient>\n</aapt:attr>\n</path>\n"
                File(drawables, "${name}_front.xml").writeText(vector(body + parts))
                File(mipmaps, "$name.xml").writeText(
                    head + "<adaptive-icon xmlns:android=\"$android\">\n" +
                        "    <background android:drawable=\"@drawable/ic_launcher_background\" />\n" +
                        "    <foreground android:drawable=\"@drawable/${name}_front\" />\n" +
                        "    <monochrome android:drawable=\"@drawable/$mono\" />\n" +
                        "</adaptive-icon>\n",
                )
                val on = shape["id"] == standard["shape"] && eye["id"] == standard["eyes"] && c == (standard["color"] as Number).toInt()
                aliases.append(
                    "        <activity-alias android:name=\"app.buddy.assistant.icon.${name.removePrefix("eddie_")}\"\n" +
                        "            android:targetActivity=\"app.buddy.assistant.EddieChatActivity\" android:label=\"@string/app_name\"\n" +
                        "            android:icon=\"@mipmap/$name\" android:roundIcon=\"@mipmap/$name\" android:enabled=\"$on\" android:exported=\"true\">\n" +
                        "            <intent-filter>\n" +
                        "                <action android:name=\"android.intent.action.MAIN\" />\n" +
                        "                <category android:name=\"android.intent.category.LAUNCHER\" />\n" +
                        "            </intent-filter>\n" +
                        "            <meta-data android:name=\"android.app.shortcuts\" android:resource=\"@xml/shortcuts\" />\n" +
                        "        </activity-alias>\n",
                )
            }
        }
        manifest.get().asFile.writeText(
            head + "<manifest xmlns:android=\"$android\">\n    <application>\n$aliases    </application>\n</manifest>\n",
        )
    }
}

androidComponents {
    onVariants { variant ->
        val icons = tasks.register<EddieIcons>("eddieIcons${variant.name.replaceFirstChar { it.uppercase() }}") {
            spec.set(layout.projectDirectory.file("eddie-icons.json"))
        }
        variant.sources.res?.addGeneratedSourceDirectory(icons, EddieIcons::res)
        variant.sources.manifests.addGeneratedManifestFile(icons, EddieIcons::manifest)
    }
}
