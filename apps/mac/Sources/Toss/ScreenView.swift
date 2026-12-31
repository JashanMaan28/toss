import SwiftUI
import TossCore

/// What's on the TV. Laid out for a 560-point-wide screen and scaled from there.
struct ScreenView: View {
    @Environment(AppModel.self) private var model
    let scale: Double
    @Binding var isChoosingFile: Bool
    @Binding var isAddingAddress: Bool

    private enum Page: Hashable { case hover, help, settings, welcome, steps, launching(String), job(UUID, Int), link(AppModel.Link) }

    private var page: Page {
        if model.isHovering { return .hover }
        if model.isShowingHelp { return .help }
        if model.isShowingSettings { return .settings }
        if let app = model.launching { return .launching(app.package) }
        if let job = model.job {
            let stage = switch job.step {
            case .done: 1
            case .failed: 2
            case .clean: 3
            default: 0
            }
            return .job(job.id, stage)
        }
        if model.link != .missingADB {
            if model.guide == .welcome { return .welcome }
            if model.guide == .debugging { return .steps }
        }
        return .link(model.link)
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Palette.screen
            RadialGradient(
                colors: [model.tint.opacity(model.job == nil && !model.isHovering ? 0.22 : 0.4), .clear],
                center: .topTrailing, startRadius: 0, endRadius: 460 * scale)
            content
                .id(page)
                .transition(.blurReplace(.downUp))
                .padding(28 * scale)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            if let step = model.setupStep {
                StepBars(step: step, scale: scale)
                    .padding(28 * scale)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .transition(.opacity)
            }
        }
        .foregroundStyle(Palette.screenInk)
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .hover:
            headline("Let go to install")
        case .settings:
            SettingsView(scale: scale)
        case .help:
            HelpView(scale: scale, isAddingAddress: $isAddingAddress)
        case .welcome:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("What’s your TV?", "Setup happens once. Toss shows you how.")
                HStack(spacing: 8 * scale) {
                    Button("Fire TV") { model.choose(.fire) }.buttonStyle(ScreenButtonStyle(scale: scale))
                    Button("Google TV or Android TV") { model.choose(.android) }.buttonStyle(ScreenButtonStyle(scale: scale))
                    Button("Already set up") { model.finishGuide() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                }
            }
        case .steps:
            SetupView(scale: scale)
        case .launching:
            if let app = model.launching {
                TileArt(artwork: app.info?.artwork, name: app.name)
                    .padding(-28 * scale)
                    .accessibilityLabel("Opening \(app.name)")
            }
        case .job:
            if let job = model.job { JobView(job: job, scale: scale) }
        case .link(let link):
            linkContent(link)
        }
    }

    @ViewBuilder private func linkContent(_ link: AppModel.Link) -> some View {
        switch link {
        case .searching:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Looking for your TV", "Turn it on and use the same Wi-Fi as this Mac.")
                HStack(spacing: 8 * scale) {
                    Button("Enter address") { isAddingAddress = true }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    helpButton
                    Spinner(scale: scale)
                }
            }
        case .choose:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Choose your TV")
                VStack(alignment: .leading, spacing: 8 * scale) {
                    ForEach(model.tvs.prefix(4)) { tv in
                        Button(tv.name) { model.select(tv) }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    }
                }
                Button("Not listed?") { model.openHelp() }.buttonStyle(.plain).font(.system(size: 12.5 * scale)).underline()
            }
        case .blocked:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Allow local network access", "Toss needs it to find your TV.")
                Button("Open Settings") {
                    NSWorkspace.shared.open(.localNetworkSettings)
                }.buttonStyle(ScreenButtonStyle(scale: scale))
            }
        case .missingADB:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Get ADB", model.adbFailed ? "That didn’t work. Check your connection and try again." : "Google’s free tool for talking to your TV. 17 MB.")
                if let done = model.adbProgress {
                    Scrubber(progress: done, isWorking: done >= 1, scale: scale)
                } else {
                    HStack(spacing: 8 * scale) {
                        Button(model.adbFailed ? "Try again" : "Download") { model.getADB() }.buttonStyle(ScreenButtonStyle(scale: scale))
                        Button("Google’s terms") { NSWorkspace.shared.open(ADB.terms) }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    }
                }
            }
        case .connecting:
            waiting("Connecting", "\(model.tvName)")
        case .asleep:
            waiting("Turn on your TV", "\(model.tvName) isn’t answering. If it’s on, check debugging is too.", canHelp: true)
        case .moved(let address):
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Did your TV move?", "\(model.tvName) is now at \(address). Check that address in your TV’s network settings.")
                HStack(spacing: 14 * scale) {
                    Button("Connect") { model.confirmMove(to: address) }.buttonStyle(ScreenButtonStyle(isPrimary: true, scale: scale))
                    helpButton
                }
            }
        case .setup:
            SetupView(scale: scale)
        case .approve:
            waiting("Check your TV", "Tick Always allow, then choose \(model.selected?.kind == .fire ? "OK" : "Allow").", canHelp: true)
        case .pair:
            VStack(alignment: .leading, spacing: 18 * scale) {
                headline("Enter the code on your TV")
                CodeField(scale: scale)
            }
        case .ready:
            VStack(alignment: .leading, spacing: 16 * scale) {
                headline("Drop an app", "APK, XAPK, APKS or APKM")
                Button("Choose file") { isChoosingFile = true }.buttonStyle(ScreenButtonStyle(scale: scale))
            }
        }
    }

    private func waiting(_ title: String, _ detail: String, canHelp: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 16 * scale) {
            HStack(alignment: .bottom) {
                headline(title, detail)
                Spacer()
                if !canHelp { Spinner(scale: scale) }
            }
            if canHelp { HStack(spacing: 14 * scale) { helpButton; Spinner(scale: scale) } }
        }
    }

    private var helpButton: some View {
        Button("Not working?") { model.openHelp() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
    }

    private func headline(_ title: String, _ detail: String? = nil) -> some View {
        Headline(title: title, detail: detail, scale: scale)
    }
}

struct Headline: View {
    let title: String
    var detail: String?
    let scale: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 5 * scale) {
            Text(title)
                .font(.system(size: 29 * scale, weight: .semibold).width(.expanded))
                .tracking(-0.4 * scale)
                .lineLimit(2)
                .minimumScaleFactor(0.6)
                .accessibilityAddTraits(.isHeader)
            if let detail {
                Text(detail)
                    .font(.system(size: 14.5 * scale))
                    .foregroundStyle(Palette.screenQuiet)
                    .lineLimit(2)
            }
        }
    }
}

private struct SetupView: View {
    @Environment(AppModel.self) private var model
    let scale: Double
    @State private var switched = false

    private var isGuide: Bool { model.guide == .debugging }

    var body: some View {
        VStack(alignment: .leading, spacing: 18 * scale) {
            Headline(title: "Turn on debugging", detail: "Do this once, on your TV.", scale: scale)
            VStack(alignment: .leading, spacing: 9 * scale) {
                step(1, isFire ? "Open **Settings, My Fire TV, About**" : "Open **Settings, System, About**")
                step(2, isFire ? "Press **your TV’s name** 7 times" : "Press **Android TV OS build** 7 times")
                step(3, "Go back to **Developer options**")
                step(4, isFire ? "Turn on **ADB debugging**" : "Turn on **USB debugging**, or pair in **Wireless debugging**")
            }
            HStack(spacing: 14 * scale) {
                if isGuide {
                    Button("Find my TV") { model.finishGuide() }.buttonStyle(ScreenButtonStyle(scale: scale))
                } else {
                    Text(waiting)
                        .font(.system(size: 12.5 * scale))
                        .foregroundStyle(Palette.screenQuiet)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if model.selected?.kind ?? .unknown == .unknown {
                    link(isFire ? "Not a Fire TV?" : "Have a Fire TV?") { withAnimation(Motion.swap) { switched.toggle() } }
                }
                if !isGuide {
                    link("Not working?") { model.openHelp() }
                    Spinner(scale: scale)
                }
            }
        }
    }

    private var isFire: Bool {
        switch model.selected?.kind {
        case .fire: true
        case .android: false
        default: (model.likelyKind == .fire) != switched
        }
    }

    private func link(_ label: String, action: @escaping () -> Void) -> some View {
        Button(label, action: action).buttonStyle(.plain).font(.system(size: 12.5 * scale)).underline()
    }

    private var waiting: String {
        guard let next = model.queue.first else { return "Toss connects by itself after this." }
        return "\(next.file.deletingPathExtension().lastPathComponent) installs once you’re connected."
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(spacing: 11 * scale) {
            Text("\(number)")
                .font(.system(size: 11.5 * scale, weight: .semibold).monospacedDigit())
                .frame(width: 20 * scale, height: 20 * scale)
                .background(Palette.screenInk.opacity(0.13), in: .circle)
            Text(text).font(.system(size: 14.5 * scale))
        }
        .accessibilityElement(children: .combine)
    }
}

private struct JobView: View {
    @Environment(AppModel.self) private var model
    let job: AppModel.Job
    let scale: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 16 * scale) {
            switch job.step {
            case .done:
                Headline(title: "\(job.name) is on your TV", detail: doneDetail, scale: scale)
                HStack(spacing: 8 * scale) {
                    Button("Open on TV") { if let package = job.info?.package { model.open(package: package) } }
                        .buttonStyle(ScreenButtonStyle(scale: scale))
                    Button("Done") { model.dismiss() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                }
            case .clean:
                Headline(title: "No malware found", detail: "Install \(job.name) on your TV?", scale: scale)
                HStack(spacing: 8 * scale) {
                    Button("Install") { model.proceed() }.buttonStyle(ScreenButtonStyle(scale: scale))
                    Button("Cancel") { model.cancel() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                }
            case .failed(let problem):
                Headline(title: problem.title, detail: problem.detail, scale: scale)
                HStack(spacing: 8 * scale) {
                    if let fix = problem.fix {
                        Button(label(fix)) { model.apply(fix) }.buttonStyle(ScreenButtonStyle(scale: scale))
                    }
                    if problem.canContinue {
                        Button("Continue anyway") { model.proceed() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    }
                    Button("Dismiss") { model.dismiss() }.buttonStyle(ScreenButtonStyle(isPrimary: problem.fix == nil && !problem.canContinue, scale: scale))
                }
            default:
                HStack(alignment: .bottom) {
                    Headline(title: job.name, detail: status, scale: scale)
                        .monospacedDigit()
                    Spacer(minLength: 20)
                    Button("Cancel") { model.cancel() }.buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                }
                Scrubber(progress: job.step == .scanning ? model.protection.setupProgress ?? model.protection.scanProgress : job.progress, isWorking: job.step == .finishing, scale: scale)
            }
        }
    }

    private func label(_ fix: Problem.Fix) -> String {
        switch fix {
        case .retry: "Try again"
        case .replace: "Replace"
        case .trash: "Move to Trash"
        }
    }

    private var doneDetail: String? {
        if job.info?.isForTV == false, model.selected?.kind != .fire {
            return "Made for phones, so your TV may hide it. Open it from here."
        }
        return nil
    }

    private var status: String {
        switch job.step {
        case .scanning:
            if let done = model.protection.setupProgress {
                return "Setting up the scanner, \(done.formatted(.percent.precision(.fractionLength(0))))"
            }
            return model.protection.state == .updating ? "Updating the scanner" : "Checking for malware"
        case .sending(let sent, let total):
            let more = model.queue.isEmpty ? "" : ", \(model.queue.count) more after this"
            return "\(sent.formatted(.byteCount(style: .file))) of \(total.formatted(.byteCount(style: .file)))\(more)"
        case .finishing: return "Installing. Your TV may ask you to confirm."
        default: return "Opening"
        }
    }
}

/// Install progress, drawn like a video's.
private struct Scrubber: View {
    /// Nil while there's nothing to measure.
    let progress: Double?
    let isWorking: Bool
    let scale: Double
    @State private var isDimmed = false
    @State private var isAcross = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Capsule().fill(Palette.screenInk.opacity(0.18))
            .overlay {
                GeometryReader { box in
                    if let progress {
                        Capsule().fill(Palette.screenInk)
                            .frame(width: max(box.size.height, box.size.width * progress))
                            .opacity(isDimmed ? 0.45 : 1)
                    } else if reduceMotion {
                        Capsule().fill(Palette.screenInk.opacity(0.3))
                    } else {
                        Capsule().fill(Palette.screenInk)
                            .frame(width: box.size.width * 0.3)
                            .offset(x: isAcross ? box.size.width * 0.7 : 0)
                            .onAppear { withAnimation(.easeInOut(duration: 1.1).repeatForever()) { isAcross = true } }
                            .onDisappear { isAcross = false }
                    }
                }
            }
            .frame(height: 5 * scale)
            .onChange(of: isWorking, initial: true) { _, working in
                guard working, !reduceMotion else { isDimmed = false; return }
                withAnimation(.easeInOut(duration: 0.8).repeatForever()) { isDimmed = true }
            }
            .accessibilityElement()
            .accessibilityLabel("Progress")
            .accessibilityValue(progress.map { $0.formatted(.percent.precision(.fractionLength(0))) } ?? "In progress")
    }
}

struct Spinner: View {
    let scale: Double
    var body: some View {
        ProgressView().controlSize(.small).scaleEffect(scale).environment(\.colorScheme, .dark)
            .accessibilityLabel("Waiting")
    }
}

/// How far along setup is.
private struct StepBars: View {
    let step: Int
    let scale: Double

    var body: some View {
        HStack(spacing: 5 * scale) {
            ForEach(1...3, id: \.self) { i in
                Capsule().fill(Palette.screenInk.opacity(0.18))
                    .overlay(alignment: .leading) {
                        GeometryReader { box in Capsule().fill(Palette.screenInk).frame(width: i <= step ? box.size.width : 0) }
                    }
                    .frame(width: 34 * scale, height: 4 * scale)
            }
        }
        .animation(Motion.land, value: step)
        .accessibilityElement()
        .accessibilityLabel("Step \(step) of 3")
    }
}

private struct CodeField: View {
    @Environment(AppModel.self) private var model
    let scale: Double
    @State private var code = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: 8 * scale) {
            ForEach(0..<6, id: \.self) { i in
                let digits = Array(code)
                Text(i < digits.count ? String(digits[i]) : " ")
                    .font(.system(size: 26 * scale, weight: .semibold).monospacedDigit())
                    .frame(width: 44 * scale, height: 54 * scale)
                    .background(Palette.screenInk.opacity(0.1), in: .rect(cornerRadius: 9 * scale, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 9 * scale, style: .continuous)
                            .strokeBorder(Palette.screenInk.opacity(isFocused && i == digits.count ? 0.9 : 0), lineWidth: 2)
                    }
            }
            if model.isPairing { Spinner(scale: scale).padding(.leading, 8 * scale) }
        }
        .modifier(Shake(count: Double(model.pairFailures)))
        .animation(.linear(duration: 0.35), value: model.pairFailures)
        .background {
            TextField("Code", text: $code)
                .textFieldStyle(.plain)
                .focused($isFocused)
                .opacity(0.02)
                .accessibilityLabel("6-digit code from your TV")
        }
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .onAppear { isFocused = true }
        .onChange(of: code) { _, new in
            let digits = String(new.filter(\.isNumber).prefix(6))
            if digits != new { code = digits } else if digits.count == 6 { model.pair(code: digits) }
        }
        .onChange(of: model.pairFailures) { code = ""; isFocused = true }
        if model.pairFailures > 0 {
            Text("That code didn’t work. Enter the one showing now.")
                .font(.system(size: 13 * scale)).foregroundStyle(Palette.screenQuiet)
        }
    }
}

private nonisolated struct Shake: GeometryEffect {
    var count: Double
    var animatableData: Double {
        get { count }
        set { count = newValue }
    }
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: sin(count * .pi * 6) * 7, y: 0))
    }
}
