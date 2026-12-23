plugins {
    id("com.android.application")
    kotlin("plugin.compose")
}

// Keeps every build installable over the last one. Without these properties a release build is signed with this computer's debug key.
val keystore = providers.gradleProperty("halftone.keystore").orNull

android {
    namespace = "dev.hamzawi.halftone"
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        applicationId = "dev.hamzawi.halftone"
        minSdk = 29
        targetSdk = 37
        versionCode = 2
        versionName = "0.1.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    signingConfigs {
        if (keystore != null) create("own") {
            storeFile = file(keystore)
            storePassword = providers.gradleProperty("halftone.keystore.password").get()
            keyAlias = "halftone"
            keyPassword = storePassword
        }
    }
    // -PtestRelease runs the tests on code that Android runs at full speed, for measuring. Not shrunk, because the tests need all of it.
    val testRelease = providers.gradleProperty("testRelease").isPresent
    if (testRelease) testBuildType = "release"
    buildTypes {
        release {
            isMinifyEnabled = !testRelease
            isShrinkResources = !testRelease
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.getByName(if (keystore != null) "own" else "debug")
        }
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    // the sample photos are the iOS app's
    sourceSets["main"].assets.srcDir("../../ios/Halftone/Samples")
    lint { warningsAsErrors = true; disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "NewerVersionAvailable") } // Dependabot does these
}
kotlin { compilerOptions { allWarningsAsErrors = true } }

dependencies {
    implementation(project(":core"))
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")

    androidTestImplementation(platform("androidx.compose:compose-bom:2026.12.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation(kotlin("test"))
}
