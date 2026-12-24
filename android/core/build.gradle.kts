// The editing engine. Plain Kotlin: nothing here may depend on Android.
plugins { kotlin("jvm") }

kotlin {
    explicitApi()
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11
        freeCompilerArgs.add("-Xjdk-release=11") // newer Java calls don't exist on older Android versions
        allWarningsAsErrors = true
    }
}
java {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
}

dependencies { testImplementation(kotlin("test")) }

// the presets are shared with the iOS app
sourceSets.main { resources.srcDir("../../ios/HalftoneCore/Sources/HalftoneCore/Resources") }

// the reference results made with the web editor, shared with the iOS engine's tests
sourceSets.test { resources.srcDir("../../ios/HalftoneCore/Tests/HalftoneCoreTests/Fixtures") }

tasks.test {
    useJUnitPlatform()
    maxHeapSize = "256m" // about what a phone allows, so pixels that end up on the heap are noticed
    jvmArgs("-XX:MaxDirectMemorySize=2g")
    testLogging { showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
