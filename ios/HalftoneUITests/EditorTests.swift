import XCTest

/// Uses the app the way a person would and keeps a screenshot of each step.
final class EditorTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-empty-library"]
        app.launch()
    }

    /// Failures say what was on the screen, because the test log is often all there is to go on.
    override func record(_ issue: XCTIssue) {
        var i = issue
        if let app { i.compactDescription += " SCREEN " + app.debugDescription.replacingOccurrences(of: "\n", with: " | ") }
        super.record(i)
    }
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways
        add(a)
    }
    private func find(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    @discardableResult private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let e = find(id)
        XCTAssertTrue(e.waitForExistence(timeout: 10), "\(id) is missing", file: file, line: line)
        e.tap()
        return e
    }
    /// Taps a look. If it isn't hittable that is a failure, but a touch in its middle still goes ahead, to show whether a finger works and to check the rest.
    private func tapLook(_ e: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        guard e.waitForExistence(timeout: 10) else { return XCTFail("\(e) is missing", file: file, line: line) }
        if e.isHittable { return e.tap() }
        for _ in 0..<4 where !app.windows.firstMatch.frame.insetBy(dx: 20, dy: 0).contains(e.frame) { app.scrollViews.firstMatch.swipeLeft(velocity: .slow) } // out of sight
        if e.isHittable { return e.tap() }
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTFail("\(e.identifier) isn't hittable; a finger \(e.isSelected ? "works" : "doesn't work either")", file: file, line: line)
    }
    private var canvas: XCUIElement { find("canvas") }
    private func at(_ x: Double, _ y: Double) -> XCUICoordinate { canvas.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }
    private func openSample(_ id: String = "astronaut") {
        app.buttons["Add"].firstMatch.tap()
        app.buttons[id.capitalized].firstMatch.tap()
        XCTAssertTrue(canvas.waitForExistence(timeout: 20), "the editor should open")
        sleep(1)
    }
    /// The tool strip scrolls sideways on iPhone.
    private func tool(_ id: String) {
        let e = find("tool-\(id)")
        XCTAssertTrue(e.waitForExistence(timeout: 5), id)
        for _ in 0..<6 where !e.isHittable {
            let c = find("colors") // always at the end of the strip
            let later = e.frame.midX > app.frame.midX
            c.coordinate(withNormalizedOffset: CGVector(dx: later ? -1 : -5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: c.coordinate(withNormalizedOffset: CGVector(dx: later ? -5 : -1, dy: 0.5)))
        }
        e.tap()
    }

    func testNewCanvas() {
        app.buttons["New Canvas"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Create"].waitForExistence(timeout: 10))
        shot("00 New Canvas")
        app.buttons["Create"].tap()
        XCTAssertTrue(canvas.waitForExistence(timeout: 20), "the editor should open")
    }

    /// What a new person sees: things to try, the tool guide, and tips that wait until they are useful.
    func testNewPerson() {
        app.terminate()
        app.launchArguments = ["-empty-library", "-tips", "-toast-seconds", "15"]
        app.launch()
        sleep(1)
        shot("39 Welcome")
        for _ in 0..<5 where !(find("open-guide").exists && find("open-guide").isHittable) { app.swipeUp() }
        shot("40 Good to Know")
        tap("open-guide")
        XCTAssertTrue(app.navigationBars["Tool Guide"].waitForExistence(timeout: 5))
        shot("41 Tool Guide")
        app.buttons["Close"].firstMatch.tap()
        for _ in 0..<3 { app.swipeDown() } // a card under the bar at the top counts as hittable
        tap("try-coffee")
        XCTAssertTrue(find("session").waitForExistence(timeout: 20), "Make Colors Pop should open the photo with the sliders ready")
        XCTAssertTrue(app.staticTexts["Compare with the Original"].waitForExistence(timeout: 10))
        shot("42 Make Colors Pop")
        app.sliders.firstMatch.adjust(toNormalizedSliderPosition: 0.9)
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Change It Any Time"].waitForExistence(timeout: 10))
        shot("43 Layers Tip")
        app.buttons["More"].firstMatch.tap()
        app.buttons["Tool Guide"].firstMatch.tap()
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText("eras")
        shot("44 Search")
        app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Eraser'")).firstMatch.tap()
        XCTAssertTrue(find("toast").waitForExistence(timeout: 5), "the first use of a tool should say what it does")
        shot("49 First Use")
        XCTAssertTrue(find("tool-eraser").isHittable, "the strip should scroll to a tool picked elsewhere")
    }

    /// The same at the largest text size, and turned sideways.
    func testNewPersonLargeText() {
        app.terminate()
        app.launchArguments = ["-empty-library", "-tips", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        for i in 0..<4 { shot("5\(i) Large Welcome"); app.swipeUp() }
        app.buttons["Tool Guide"].firstMatch.tap()
        sleep(1)
        shot("54 Large Tool Guide")
        app.buttons["Close"].firstMatch.tap()
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        for _ in 0..<6 { app.swipeDown() }
        shot("55 Large Landscape Welcome")
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
        app.launch()
        for _ in 0..<8 where !(find("try-coffee").exists && (150..<600).contains(find("try-coffee").frame.minY)) { app.swipeUp(velocity: .slow) }
        tap("try-coffee")
        XCTAssertTrue(app.staticTexts["Compare with the Original"].waitForExistence(timeout: 20))
        shot("56 Large Compare Tip")
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Change It Any Time"].waitForExistence(timeout: 10))
        shot("57 Large Layers Tip")
    }

    func testTryRetouchAndTitle() {
        tap("try-cat")
        XCTAssertTrue(canvas.waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertTrue(app.buttons["Spot Healing"].firstMatch.exists)
        shot("45 Retouch")
        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Halftone"].waitForExistence(timeout: 20))
        shot("46 Gallery with Things to Try")
        for _ in 0..<3 where !find("try-rocket").isHittable { app.swipeUp() }
        tap("try-rocket")
        XCTAssertTrue(canvas.waitForExistence(timeout: 20))
        sleep(2)
        at(0.5, 0.45).tap()
        XCTAssertTrue(find("text-input").waitForExistence(timeout: 5), "Add a Title should be ready to type")
        shot("47 Add a Title")
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Halftone"].waitForExistence(timeout: 20))
        for _ in 0..<3 { app.swipeUp() }
        tap("try-astronaut")
        XCTAssertTrue(canvas.waitForExistence(timeout: 20))
        // the simulator can't find subjects, but it has to say so
        XCTAssertTrue(find("toast").waitForExistence(timeout: 15) || app.buttons["Undo"].isEnabled)
        shot("48 Cut Out a Person")
        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Halftone"].waitForExistence(timeout: 20))
        for _ in 0..<3 where !app.buttons["Hide Things to Try"].firstMatch.isHittable { app.swipeUp() }
        app.buttons["Hide Things to Try"].firstMatch.tap()
        XCTAssertTrue(find("try-rocket").waitForNonExistence(timeout: 5))
    }

    func testRetouchAndReopen() {
        shot("01 Start")
        openSample()
        shot("02 Editor")
        // what most people need first is in sight, in this order
        let first = ["Presets", "Adjust", "Filters", "Crop", "tool-spotHeal", "tool-text"].map { find($0).frame }
        for (a, b) in zip(first, first.dropFirst()) { XCTAssertTrue(a.maxX <= b.minX || a.maxY <= b.minY) }
        if UIDevice.current.userInterfaceIdiom == .phone { XCTAssertTrue(first[0].minX >= 0 && first[3].maxX <= find("colors").frame.minX, "Presets, Adjust, Filters and Crop should be in sight without scrolling") }
        XCTAssertFalse(app.buttons["Undo"].isEnabled)
        tool("brush")
        at(0.35, 0.4).press(forDuration: 0.15, thenDragTo: at(0.65, 0.45))
        XCTAssertTrue(app.buttons["Undo"].isEnabled, "the brush stroke should be undoable")
        shot("03 Brush")
        app.buttons["Undo"].tap()
        XCTAssertTrue(app.buttons["Redo"].isEnabled)
        app.buttons["Redo"].tap()

        app.buttons["Layers"].tap()
        XCTAssertTrue(find("layer-Background").waitForExistence(timeout: 5))
        shot("04 Layers")
        tap("add-layer")
        app.buttons["New Layer"].firstMatch.tap()
        XCTAssertTrue(find("layer-Layer 2").waitForExistence(timeout: 5) || find("layer-Layer 1").exists)
        app.buttons["History"].firstMatch.tap()
        XCTAssertTrue(app.collectionViews.buttons["Brush"].waitForExistence(timeout: 5))
        shot("05 History")
        closePanel()

        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Halftone"].waitForExistence(timeout: 20))
        let tile = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Astronaut'")).firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 10), "the project should be saved")
        sleep(1)
        shot("06 Gallery")
        tile.tap()
        XCTAssertTrue(canvas.waitForExistence(timeout: 20))
        app.buttons["Layers"].tap()
        XCTAssertTrue(find("layer-Background").waitForExistence(timeout: 5))
    }

    private func closePanel() {
        // a sheet on iPhone, a column on iPad
        if UIDevice.current.userInterfaceIdiom == .pad { app.buttons["Layers"].firstMatch.tap() } else {
            let bar = app.navigationBars.element(boundBy: app.navigationBars.count - 1)
            bar.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.2)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)))
        }
        sleep(1)
    }

    func testAdjustFilterAndCrop() {
        openSample("coffee")
        tap("Adjust")
        app.buttons["Curves"].tap()
        XCTAssertTrue(find("curve").waitForExistence(timeout: 5))
        let c = find("curve")
        c.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.7)).press(forDuration: 0.1, thenDragTo: c.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.45)))
        shot("07 Curves")
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Undo"].isEnabled)

        tap("Adjust")
        app.buttons["Color Balance"].tap()
        sleep(1)
        shot("08 Color Balance")
        app.buttons["Cancel"].tap()

        // back to the photo: adjustment layers have no pixels to filter
        app.buttons["Layers"].tap()
        tap("layer-Background")
        closePanel()
        tap("Filters")
        shot("09 Filters")
        app.buttons["Mosaic"].tap()
        sleep(1)
        shot("10 Pixelate")
        app.buttons["Done"].tap()

        tap("Crop")
        XCTAssertTrue(find("aspect").waitForExistence(timeout: 5))
        tap("aspect")
        app.buttons["Square"].tap()
        app.sliders.firstMatch.adjust(toNormalizedSliderPosition: 0.6)
        sleep(1)
        shot("11 Crop")
        app.buttons["Done"].tap()
        sleep(1)
        shot("12 Cropped")
    }

    /// Trying ready-made looks, changing the strength, and saving settings for other photos.
    func testPresets() {
        continueAfterFailure = true
        openSample("coffee")
        tap("Presets")
        XCTAssertTrue(find("preset-vivid").waitForExistence(timeout: 5))
        sleep(1)
        shot("60 Presets")
        tapLook(find("preset-vivid"))
        XCTAssertEqual(app.sliders["Strength"].value as? String, "100%")
        app.sliders["Strength"].adjust(toNormalizedSliderPosition: 0.8)
        XCTAssertNotEqual(app.sliders["Strength"].value as? String, "100%")
        tap("group-Film")
        tapLook(find("preset-faded-print"))
        XCTAssertEqual(app.sliders["Strength"].value as? String, "100%", "a new look starts at full strength")
        sleep(1)
        shot("61 Faded Print")
        app.buttons["Done"].firstMatch.tap()

        // the next preset takes the place of the last one
        tap("Presets")
        XCTAssertTrue(find("preset-faded-print").waitForExistence(timeout: 5), "the preset in use should be in sight")
        XCTAssertTrue(find("preset-faded-print").isSelected)
        tapLook(find("preset-sunny-roll"))
        app.buttons["Done"].firstMatch.tap()
        app.buttons["Layers"].firstMatch.tap()
        XCTAssertTrue(find("layer-Sunny Roll: Curves").waitForExistence(timeout: 5))
        XCTAssertFalse(find("layer-Faded Print: Curves").exists)
        shot("62 Preset Layers")
        closePanel()

        tap("Adjust")
        app.buttons["Save as Preset…"].firstMatch.tap()
        XCTAssertTrue(find("preset-name").waitForExistence(timeout: 5))
        find("preset-name").tap()
        find("preset-name").typeText("Cafe")
        sleep(1)
        shot("63 New Preset")
        app.buttons["Save"].firstMatch.tap()
        let mine = app.buttons["Cafe"].firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 5))
        XCTAssertTrue(mine.isSelected)
        sleep(1)
        shot("64 Yours")
        app.buttons["Done"].firstMatch.tap()
        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Halftone"].waitForExistence(timeout: 20))

        openSample("cat")
        tap("Presets")
        tap("group-Yours")
        tapLook(mine)
        XCTAssertTrue(app.sliders["Strength"].waitForExistence(timeout: 5), "a saved preset should work on another photo")
        sleep(1)
        shot("65 Yours on Another Photo")
        mine.press(forDuration: 1.2)
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(mine.waitForNonExistence(timeout: 5))
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertFalse(app.buttons["Undo"].isEnabled, "cancelling leaves nothing behind")
    }

    /// A finger that lets go near zero leaves the slider at zero, and one that keeps going gets away from it.
    func testSlidersSnapToZero() {
        openSample("coffee")
        tap("Crop")
        XCTAssertTrue(find("aspect").waitForExistence(timeout: 5))
        let s = app.sliders.firstMatch
        func at(_ x: Double) -> XCUICoordinate { s.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)) }
        func drag(_ a: Double, _ b: Double) -> String { at(a).press(forDuration: 0.1, thenDragTo: at(b), withVelocity: .slow, thenHoldForDuration: 0.2); return s.value as? String ?? "" }
        XCTAssertEqual(s.value as? String, "0.0°")
        for slip in [0.02, 10 / s.frame.width] { XCTAssertEqual(drag(0.5, 0.5 + slip), "0.0°", "a small slip of \(slip) shouldn't leave zero") }
        let away = drag(0.5, 0.75)
        XCTAssertGreaterThan(Double(away.dropLast()) ?? 0, 10, "a slow drag should get away from zero: \(away)")
        // take the thumb where it stopped gliding, which differs from run to run, and stop near the middle; until the finger lifts the thumb trails it by about 18 points
        sleep(1)
        let degrees = Double((s.value as? String ?? "").dropLast()) ?? 0, thumb = 37.0, width = s.frame.width
        let place = 0.53 + 0.47 * degrees / 45
        XCTAssertEqual(drag((thumb / 2 + place * (width - thumb)) / width, 0.5 - 14 / width), "0.0°", "letting go near zero should give zero, from \(degrees)")
        shot("56 Snapped to Zero")
    }

    func testTextShapesAndSelection() {
        openSample("rocket")
        tool("rectShape")
        at(0.3, 0.45).press(forDuration: 0.15, thenDragTo: at(0.7, 0.52))
        shot("13 Shape")
        tool("text")
        at(0.4, 0.4).tap()
        let input = find("text-input")
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("Lift off")
        shot("14 Text")
        app.buttons["Done"].firstMatch.tap()
        sleep(1)
        tool("marquee")
        at(0.25, 0.42).press(forDuration: 0.15, thenDragTo: at(0.75, 0.55))
        sleep(1)
        shot("15 Selection")
        tap("Transform")
        sleep(1)
        shot("16 Transform")
        app.buttons["Cancel"].tap()
        app.buttons["More"].tap()
        sleep(1)
        shot("17 More")
        app.buttons["Layer"].tap()
        sleep(1)
        shot("18 Layer Menu")
        app.buttons["Effects…"].tap()
        let shadow = app.switches["Drop Shadow"]
        XCTAssertTrue(shadow.waitForExistence(timeout: 5))
        shadow.switches.firstMatch.exists ? shadow.switches.firstMatch.tap() : shadow.tap()
        sleep(1)
        shot("19 Effects")
        app.buttons["Done"].firstMatch.tap()
        sleep(1)
        app.buttons["Export"].tap()
        XCTAssertTrue(find("share").waitForExistence(timeout: 5))
        shot("20 Export")
    }

    /// On iPhone the layers panel is a sheet too: whatever opens from it, or while it's up, has to take its place.
    func testSheetsWhileLayersIsOpen() {
        openSample("coffee")
        func layers() { app.buttons["Layers"].firstMatch.tap(); XCTAssertTrue(find("layer-Background").waitForExistence(timeout: 5)) }
        func opens(_ e: XCUIElement, _ what: String, close: String) {
            XCTAssertTrue(e.waitForExistence(timeout: 5), "\(what) should open while Layers is open")
            sleep(1)
            shot(what)
            app.buttons[close].firstMatch.tap()
            XCTAssertTrue(e.waitForNonExistence(timeout: 5), "\(what) should close")
        }
        func ready() { if !find("layer-Background").exists { layers() } }

        ready()
        app.buttons["Effects"].firstMatch.tap()
        opens(app.switches["Drop Shadow"], "24 Effects from Layers", close: "Done")
        ready()
        find("layer-Background").press(forDuration: 1.2)
        app.buttons["Effects…"].firstMatch.tap()
        opens(app.switches["Drop Shadow"], "25 Effects from a Layer", close: "Done")
        ready()
        app.buttons["More"].firstMatch.tap()
        app.buttons["Image"].firstMatch.tap()
        app.buttons["Image Size…"].firstMatch.tap()
        opens(app.navigationBars["Image Size"], "26 Image Size over Layers", close: "Cancel")
        ready()
        app.buttons["Export"].firstMatch.tap()
        XCTAssertTrue(find("share").waitForExistence(timeout: 5), "Export should open while Layers is open")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(find("share").waitForNonExistence(timeout: 5))
        ready()
        app.buttons["More"].firstMatch.tap()
        app.buttons["Place Photo"].firstMatch.tap()
        sleep(3)
        shot("27 Place Photo over Layers")
        // the picker is another app's, so check that the panel made way for it
        if UIDevice.current.userInterfaceIdiom == .phone { XCTAssertFalse(find("layer-Background").exists, "Place Photo should open while Layers is open") }
    }

    /// Two fingers zoom, and a two-finger tap undoes.
    func testGestures() {
        openSample("cat")
        tool("brush")
        at(0.4, 0.45).press(forDuration: 0.15, thenDragTo: at(0.6, 0.45))
        XCTAssertTrue(app.buttons["Undo"].isEnabled)
        canvas.pinch(withScale: 2.5, velocity: 2)
        sleep(1)
        shot("21 Zoomed")
        XCTAssertFalse(app.buttons["Redo"].isEnabled, "pinching must not undo")
        canvas.twoFingerTap()
        sleep(1)
        XCTAssertTrue(app.buttons["Redo"].isEnabled, "a two-finger tap should undo the stroke")
        XCTAssertFalse(app.buttons["Undo"].isEnabled, "pinching must not leave a mark")
    }

    func testLandscape() {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        sleep(2)
        shot("58 Landscape Welcome")
        openSample("coffee")
        shot("22 Landscape")
        tap("Adjust")
        app.buttons["Vibrance"].tap()
        sleep(1)
        shot("59 Landscape Vibrance")
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Layers"].firstMatch.tap()
        sleep(1)
        shot("23 Landscape Layers")
    }

    /// The main screens at the largest text size.
    func testLargeText() {
        app.terminate()
        app.launchArguments = ["-empty-library", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        sleep(1)
        shot("30 Large Start")
        openSample("coffee")
        shot("31 Large Editor")
        tool("brush")
        shot("32 Large Brush")
        app.buttons["Layers"].firstMatch.tap()
        sleep(1)
        shot("33 Large Layers")
        for _ in 0..<4 where !find("layer-Background").exists { app.collectionViews.firstMatch.swipeUp() }
        XCTAssertTrue(find("layer-Background").waitForExistence(timeout: 5))
        shot("35 Large Layer Row")
        closePanel()
        tap("Crop")
        sleep(1)
        shot("34 Large Crop")
    }

    /// Apple's own checks: contrast, touch target size, missing labels and cut-off text.
    func testAccessibility() throws {
        try audit("start")
        openSample("coffee")
        try audit("editor")
        app.buttons["Layers"].firstMatch.tap()
        sleep(1)
        try audit("layers")
        closePanel()
        tap("Presets")
        sleep(1)
        continueAfterFailure = true // the audit below turns this off again
        tapLook(find("preset-crisp"))
        try audit("presets")
        app.buttons["Cancel"].firstMatch.tap()
        tap("Crop")
        sleep(1)
        try audit("crop")
    }
    /// Reports that were checked by hand and are wrong, by screen, kind and label. Anything else fails the test.
    private static let checked: [String: Set<String>] = [
        // these wrap or shrink a little at the largest text size, and testLargeText's screenshots show all of the text
        "layers Text clipped": ["Blend Mode", "Opacity", "Transparency", "Effects", "Background"],
        "crop Text clipped": ["Freeform"],
    ]
    private func audit(_ screen: String) throws {
        continueAfterFailure = true
        defer { continueAfterFailure = false }
        try app.performAccessibilityAudit(for: [.contrast, .hitRegion, .sufficientElementDescription, .textClipped, .trait]) { issue in
            // the picture itself has whatever colours it has
            if issue.element?.identifier == "canvas" { return true }
            if let e = issue.element, Self.checked["\(screen) \(issue.compactDescription)"]?.contains(e.label) == true { return true }
            // looks that are scrolled out of the panel can't be seen, so there is nothing to measure
            if screen == "presets", let e = issue.element, e.frame.minX >= self.find("session").frame.maxX { return true }
            // the audit only estimates contrast and is sometimes wrong, so its reports are measured on the screen; 4.5:1 is the minimum for small text
            if issue.auditType == .contrast, let e = issue.element, let c = Self.contrast(e.screenshot().image) {
                print("error: measured \(screen) '\(e.label)' \(String(format: "%.2f", c)):1, \(c >= 4.5 ? "which is enough" : "too low")")
                if c >= 4.5 { return true }
            }
            print("error: audit \(screen): \(issue.compactDescription) \(issue.element?.debugDescription.prefix(300).replacingOccurrences(of: "\n", with: " | ") ?? "")")
            return false
        }
    }
    /// The contrast between the most common brightness in a picture of some text, its background, and the brightness furthest from it, the text.
    private static func contrast(_ image: UIImage) -> Double? {
        guard let cg = image.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let drawn = px.withUnsafeMutableBytes { p -> Bool in
            guard let c = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn, w * h > 100 else { return nil }
        func linear(_ v: UInt8) -> Double { let s = Double(v) / 255; return s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4) }
        let light = stride(from: 0, to: px.count, by: 4).map { i in 0.2126 * linear(px[i]) + 0.7152 * linear(px[i + 1]) + 0.0722 * linear(px[i + 2]) }.sorted()
        // text covers less than half of its frame, so the middle value is background; the outermost 1% may be noise
        let back = light[light.count / 2], ends = [light[light.count / 100], light[light.count - 1 - light.count / 100]]
        return ends.map { (max($0, back) + 0.05) / (min($0, back) + 0.05) }.max()
    }
}
