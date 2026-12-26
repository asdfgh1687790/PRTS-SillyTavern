plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.prts.sillytavern"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.prts.sillytavern"
        minSdk = 24
        targetSdk = 35
        versionCode = 232
        versionName = "2.3.2"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }

        val verFile = file("src/main/assets/st-bundle.version")
        val bundleVer = if (verFile.exists()) verFile.readText().trim() else "dev"
        buildConfigField("String", "ST_BUNDLE_VERSION", "\"$bundleVer\"")
    }

    signingConfigs {
        val ksPath = System.getenv("PRTS_KEYSTORE_PATH")
        if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = System.getenv("PRTS_KEYSTORE_PASS") ?: "prts123456"
                keyAlias = System.getenv("PRTS_KEY_ALIAS") ?: "prts"
                keyPassword = System.getenv("PRTS_KEY_PASS") ?: "prts123456"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val relSign = signingConfigs.findByName("release")
            signingConfig = relSign ?: signingConfigs.getByName("debug")
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        jniLibs {
            // Required so Android extracts libnode.so, librobin2api.so, libautoclaw2api.so to executable nativeLibraryDir
            useLegacyPackaging = true
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    androidResources {
        noCompress += listOf("zip")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
