import AppKit
import CryptoKit
import Network
import SwiftUI
import TossCore

@Observable
final class AppModel {
    enum Link: Hashable { case searching, choose, blocked, missingADB, connecting, asleep, moved(String), setup, approve, pair, ready }

    struct Job: Identifiable, Equatable {
        enum Step: Equatable { case reading, scanning, clean, sending(Int, of: Int), finishing, done, failed(Problem) }
        let id = UUID()
        let file: URL
        /// Where the file was dropped, in window coordinates.
        let origin: CGPoint?
        var info: APKInfo?
        var step = Step.reading
        /// Fingerprint of what the scanner looked at.
        var scanned: String?
        /// Fingerprint the person said yes to. If the file changes after that, it's scanned again.
        var approved: String?

        var name: String { info?.label ?? file.deletingPathExtension().lastPathComponent }
        var isActive: Bool {
            switch step {
            case .done, .failed: false
            default: true
            }
        }
        /// Nil while there's nothing to measure.
        var progress: Double? {
            switch step {
            case .reading, .scanning: nil
            case .clean, .failed: 0
            case .sending(let sent, let total): total > 0 ? Double(sent) / Double(total) : 0
            case .finishing, .done: 1
            }
        }
    }

    private(set) var tvs: [TV] = []
    private(set) var link = Link.searching
    private(set) var tvDetails: TVDetails?
    private(set) var apps: [TVApp] = []
    private(set) var appsLoaded = false
    private(set) var job: Job?
    private(set) var queue: [(file: URL, origin: CGPoint?, approved: String?)] = []
    private(set) var launching: TVApp?
    private(set) var removing: Set<String> = []
    private(set) var isPairing = false
    private(set) var pairFailures = 0
    /// Artwork of the app being dragged over the window.
    private(set) var hoverArt: Artwork?
    var isHovering = false
    private(set) var isShowingSettings = false
    let protection = Protection()
    let updates = Updates()

    /// First-run questions, before there's any TV to talk about.
    enum Guide { case welcome, debugging, finished }
    private(set) var guide = Guide.finished
    /// What the person said they have. Used until the TV itself says.
    private(set) var likelyKind = UserDefaults.standard.string(forKey: "kind") == "android" ? TV.Kind.android : .fire
    /// How far getting ADB has come. Nil when it isn't being downloaded.
    private(set) var adbProgress: Double?
    private(set) var adbFailed = false

    private(set) var isShowingHelp = false
    private(set) var isOnline = true
    /// What the TV last did when knocked on. Only checked while help is open.
    private(set) var answer: ADB.Answer?
    private var knocking: Task<Void, Never>?
    private let network = NWPathMonitor()

    private(set) var selectedID: String? = UserDefaults.standard.string(forKey: "tv")
    private var manual: [TV] = []
    private let discovery = Discovery()
    private var devices: [ADBDevice] = []
    private var connection: TVConnection?
    private var work: Task<Void, Never>?
    private var launchTimer: Task<Void, Never>?
    private var hoverTask: Task<Void, Never>?
    private var isServerUp = false
    private let started = ContinuousClock.now
    /// Whether a connection was tried since the TV was picked. Until then it's too early to ask for setup.
    private var hasTried = false
    /// TVs that connected before. If one goes quiet it's most likely off, not missing setup.
    private var trusted = Set(UserDefaults.standard.stringArray(forKey: "known") ?? [])

    private var homes = Homes(UserDefaults.standard.dictionary(forKey: "homes") as? [String: String] ?? [:]) {
        didSet { UserDefaults.standard.set(homes.places, forKey: "homes") }
    }

    var selected: TV? { tvs.first { $0.id == selectedID } }
    var tvName: String { selected?.name ?? selectedID ?? "Your TV" }
    var tint: Color {
        let art = hoverArt ?? launching?.info?.artwork ?? job?.info?.artwork
        return art.map(Color.init(artwork:)) ?? Palette.idleGlow
    }

    // MARK: Connecting

    func run() async {
        manual = (UserDefaults.standard.stringArray(forKey: "addresses") ?? []).map { TV(id: $0, name: $0, host: $0) }
        for tv in manual where homes[tv.id] == nil { homes.remember(tv) }
        if selectedID == nil, trusted.isEmpty, !UserDefaults.standard.bool(forKey: "welcomed") { guide = .welcome }
        protection.start()
        updates.start()
        discovery.start()
        network.pathUpdateHandler = { [weak self] path in
            let isOnline = path.status == .satisfied
            Task { @MainActor in self?.isOnline = isOnline }
        }
        network.start(queue: .main)
        async let watching: Void = watchDevices()
        async let connecting: Void = keepConnected()
        _ = await (watching, connecting)
    }

    private func watchDevices() async {
        while !Task.isCancelled {
            do {
                try await ADB.startServer()
                isServerUp = true
                for await list in ADB.devices() { devices = list; await refreshLink() }
            } catch {}
            isServerUp = false
            devices = []
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func keepConnected() async {
        while !Task.isCancelled {
            await refreshLink()
            if [.setup, .connecting, .asleep].contains(link) { await tryConnecting() }
            try? await Task.sleep(for: .seconds(1.5))
        }
    }

    private func tryConnecting() async {
        guard let tv = selected, let host = tv.host, homes.moved(tv) == nil else { return }
        for stale in devices where stale.state == .offline && matches(stale, tv) { await ADB.disconnect(stale.serial) }
        defer { if selectedID == tv.id { hasTried = true } }
        if let service = discovery.wireless.first(where: { $0.host == host }), await ADB.isOpen(host, port: service.port) {
            _ = await ADB.connect("\(host):\(service.port)")
        } else if await ADB.isOpen(host, port: 5555) {
            _ = await ADB.connect("\(host):5555")
        }
    }

    private func matches(_ device: ADBDevice, _ tv: TV) -> Bool {
        guard let host = tv.host else { return device.serial == tv.id }
        if device.serial.hasPrefix("\(host):") { return true }
        return discovery.wireless.contains { $0.host == host && device.serial.hasPrefix("\($0.name)._adb-tls-connect.") }
    }

    private func refreshLink() async {
        // Fire TVs change their service name on restart, so they're remembered by title.
        var list = discovery.fireTVs.map { TV(id: $0.title ?? $0.name, name: $0.title ?? "Fire TV", host: $0.host, kind: .fire) }
        list += discovery.androidTVs.map { TV(id: $0.name, name: $0.name, host: $0.host, kind: .android) }
        // Whoever was chosen by address stays known by it.
        for i in list.indices where list[i].host == selectedID && manual.contains(where: { $0.id == selectedID }) { list[i].id = list[i].host! }
        list += manual.filter { m in !list.contains { $0.host == m.host } }
        // Still connected, whatever the network says its name is now.
        if let id = selectedID, let home = homes[id], !list.contains(where: { $0.host == home }),
           devices.contains(where: { $0.state == .ready && $0.serial.hasPrefix("\(home):") }) {
            list.append(TV(id: id, name: selected?.host == home ? selected!.name : id, host: home, kind: selected?.kind ?? .unknown))
        }
        list = homes.arrange(list, besides: devices.map(\.serial))
        let known = list
        list += devices.filter { d in !known.contains { matches(d, $0) } }.map { device in
            tvs.first { $0.id == device.serial && $0.host == nil } ?? TV(id: device.serial, name: device.serial)
        }
        if list != tvs { tvs = list }
        guard let tv = selected else {
            if let selectedID, trusted.contains(selectedID), !isAwaitingRemembered, isServerUp { return setLink(.asleep) }
            setLink(!isServerUp && ADB.locate() == nil ? .missingADB : discovery.isBlocked ? .blocked : tvs.isEmpty || isAwaitingRemembered ? .searching : .choose)
            return
        }
        if let address = homes.moved(tv) { return setLink(.moved(address)) }
        let mine = devices.filter { matches($0, tv) }
        if let ready = mine.first(where: { $0.state == .ready }) {
            if connection?.serial != ready.serial || link != .ready { await attach(ready.serial) }
        } else if ADB.locate() == nil, !isServerUp {
            setLink(.missingADB)
        } else if mine.contains(where: { $0.state == .needsApproval }) {
            setLink(.approve)
        } else if discovery.pairing.contains(where: { $0.host == tv.host }) {
            setLink(.pair)
        } else {
            setLink(!hasTried ? .connecting : trusted.contains(tv.id) ? .asleep : .setup)
        }
    }

    /// Gives the TV used last time a moment to show up before offering others.
    private var isAwaitingRemembered: Bool { selectedID != nil && started.duration(to: .now) < .seconds(6) }

    private func setLink(_ new: Link) {
        if new != .ready { connection = nil }
        guard link != new else { return }
        withAnimation(Motion.swap) { link = new }
    }

    private func attach(_ serial: String) async {
        let candidate = TVConnection(serial: serial)
        guard let details = try? await candidate.details() else { return }
        connection = candidate
        tvDetails = details
        if let i = tvs.firstIndex(where: { $0.id == serial && $0.host == nil }) { tvs[i].name = details.model }
        if let selectedID, trusted.insert(selectedID).inserted {
            UserDefaults.standard.set(Array(trusted), forKey: "known")
        }
        if let tv = selected, homes[tv.id] == nil { homes.remember(tv) }
        setLink(.ready)
        Task { await loadApps() }
        startNext()
    }

    func select(_ tv: TV) {
        finishGuide()
        guard tv.id != selectedID else { return }
        work?.cancel()
        selectedID = tv.id
        hasTried = false
        if homes[tv.id] == nil, !trusted.contains(tv.id) { homes.remember(tv) }
        UserDefaults.standard.set(tv.id, forKey: "tv")
        withAnimation(Motion.swap) {
            connection = nil
            apps = []
            appsLoaded = false
            job = nil
            link = .connecting
        }
        Task { await refreshLink() }
    }

    /// The person says the TV really is at this new address.
    func confirmMove(to address: String) {
        guard let tv = selected, homes.moved(tv) == address else { return }
        homes[tv.id] = address
        hasTried = false
        Task { await refreshLink() }
    }

    func add(address: String) {
        let host = address.trimmingCharacters(in: .whitespaces).split(separator: ":").first.map(String.init) ?? ""
        guard host.wholeMatch(of: /\d{1,3}(\.\d{1,3}){3}/) != nil else { return }
        let tv = TV(id: host, name: host, host: host)
        if !manual.contains(tv) {
            manual.append(tv)
            UserDefaults.standard.set(manual.map(\.id), forKey: "addresses")
        }
        tvs.append(tv)
        select(tv)
    }

    func pair(code: String) {
        guard let service = discovery.pairing.first(where: { $0.host == selected?.host }), !isPairing else { return }
        isPairing = true
        Task {
            let paired = await ADB.pair("\(service.host):\(service.port)", code: code)
            isPairing = false
            if paired { await tryConnecting(); await refreshLink() } else { pairFailures += 1 }
        }
    }

    // MARK: Setting up

    func choose(_ kind: TV.Kind) {
        likelyKind = kind
        UserDefaults.standard.set(kind == .android ? "android" : "fire", forKey: "kind")
        withAnimation(Motion.swap) { guide = .debugging }
    }

    func finishGuide() {
        UserDefaults.standard.set(true, forKey: "welcomed")
        withAnimation(Motion.swap) { guide = .finished }
    }

    /// Where the person is on the way to their first connected TV, out of three. Nil once they've been there.
    var setupStep: Int? {
        guard trusted.isEmpty, job == nil, !isHovering, !isShowingSettings, !isShowingHelp else { return nil }
        switch guide {
        case .welcome: return nil
        case .debugging: return 1
        case .finished: break
        }
        switch link {
        case .setup: return 1
        case .searching, .choose, .connecting, .blocked: return 2
        case .approve, .pair: return 3
        case .missingADB, .asleep, .moved, .ready: return nil
        }
    }

    func getADB() {
        guard adbProgress == nil else { return }
        withAnimation(Motion.swap) { adbProgress = 0; adbFailed = false }
        Task {
            let (values, report) = AsyncStream.makeStream(of: Double.self, bufferingPolicy: .bufferingNewest(1))
            async let installing: Void = {
                defer { report.finish() }
                try await ADB.install { report.yield($0) }
            }()
            for await value in values { adbProgress = value }
            do { try await installing } catch { withAnimation(Motion.swap) { adbFailed = true } }
            withAnimation(Motion.swap) { adbProgress = nil }
        }
    }

    // MARK: Help

    func openHelp() {
        withAnimation(Motion.swap) { isShowingHelp = true; isShowingSettings = false }
        knocking?.cancel()
        answer = nil
        knocking = Task {
            while !Task.isCancelled {
                if let host = selected?.host, homes.moved(selected) == nil {
                    let new = await ADB.knock(host, port: 5555)
                    guard !Task.isCancelled else { return }
                    withAnimation(Motion.swap) { answer = new }
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    func closeHelp() {
        knocking?.cancel()
        withAnimation(Motion.swap) { isShowingHelp = false }
    }

    var checkup: Checkup {
        Checkup(isOnline: isOnline, link: link, answer: answer, kind: selected?.kind == .unknown || selected == nil ? likelyKind : selected!.kind)
    }

    // MARK: Installing

    static func supports(_ url: URL) -> Bool { AppPackage.extensions.contains(url.pathExtension.lowercased()) }

    func hover(_ urls: [URL]) {
        withAnimation(Motion.swap) { isHovering = true }
        guard let first = urls.first(where: Self.supports) else { return }
        hoverTask?.cancel()
        hoverTask = Task {
            guard let package = try? await AppPackage.open(first) else { return }
            package.removeScratch()
            guard !Task.isCancelled, isHovering else { return }
            withAnimation(Motion.glow) { hoverArt = package.info.artwork }
        }
    }

    func endHover() {
        hoverTask?.cancel()
        withAnimation(Motion.swap) { isHovering = false; hoverArt = nil }
    }

    func install(_ urls: [URL], from origin: CGPoint? = nil) {
        let files = urls.filter(Self.supports)
        guard !files.isEmpty else {
            if let file = urls.first, job?.isActive != true {
                var failed = Job(file: file, origin: nil)
                failed.step = .failed(Problem("That’s not an Android app", "Drop an APK, XAPK, APKS or APKM file."))
                withAnimation(Motion.swap) { job = failed }
            }
            return
        }
        withAnimation(Motion.swap) { queue += files.map { ($0, origin, nil) }; isShowingSettings = false; isShowingHelp = false }
        startNext()
    }

    private func startNext() {
        guard link == .ready, let connection, let details = tvDetails, job?.isActive != true, !queue.isEmpty else { return }
        let next = queue.removeFirst()
        var new = Job(file: next.file, origin: next.origin)
        new.approved = next.approved
        withAnimation(Motion.swap) { job = new }
        work = Task { await perform(new, on: connection, details: details) }
    }

    private func perform(_ new: Job, on connection: TVConnection, details: TVDetails) async {
        var package: AppPackage?, copy: PrivateCopy?
        defer { package?.removeScratch(); copy?.remove() }
        do {
            // What's scanned has to be what's installed, so nothing else gets to touch it in between.
            if protection.isOn { copy = try await PrivateCopy.make(of: new.file) }
            let opened = try await AppPackage.open(copy?.file ?? new.file, unpackingInto: copy?.folder)
            package = opened
            withAnimation(Motion.glow) { job?.info = opened.info }
            let fitted = try opened.fitted(to: details)

            let hash = copy == nil ? nil : try await fitted.fingerprint()
            if let hash, hash != new.approved {
                withAnimation(Motion.swap) { job?.step = .scanning; job?.scanned = hash }
                let verdict = try await protection.check(fitted, hash: hash)
                try Task.checkCancellation()
                guard job?.id == new.id else { return }
                if case .infected(let threat) = verdict {
                    withAnimation(Motion.swap) { job?.step = .failed(Problem(threat: threat, file: new.file)) }
                } else {
                    if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
                    withAnimation(Motion.swap) { job?.step = .clean }
                }
                return
            }

            let (steps, report) = AsyncStream.makeStream(of: TVConnection.InstallStep.self, bufferingPolicy: .bufferingNewest(1))
            async let installing: Void = {
                defer { report.finish() }
                try await connection.install(fitted, sdk: details.sdk) { report.yield($0) }
            }()
            for await step in steps where job?.id == new.id {
                withAnimation(.linear(duration: 0.12)) {
                    job?.step = switch step {
                    case .sending(let sent, let total): .sending(sent, of: total)
                    case .finishing: .finishing
                    }
                }
            }
            try await installing
            await finish(new, info: opened.info)
        } catch {
            guard job?.id == new.id else { return }
            if Task.isCancelled || error is CancellationError {
                withAnimation(Motion.swap) { job = nil }
            } else {
                let problem = Problem(error, file: new.file, app: package?.info, tv: details)
                withAnimation(Motion.swap) { job?.step = .failed(problem) }
            }
        }
        if case .failed = job?.step { return }
        startNext()
    }

    private func finish(_ finished: Job, info: APKInfo) async {
        guard job?.id == finished.id else { return }
        if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
        withAnimation(Motion.swap) { job?.step = .done }
        await loadApps(justInstalled: info)
        if queue.isEmpty, UserDefaults.standard.bool(forKey: "openAfterInstall"), job?.id == finished.id { open(package: info.package) }
        if !queue.isEmpty { try? await Task.sleep(for: .seconds(1.2)) }
    }

    func cancel() { if job?.step == .clean { dismiss() } else { work?.cancel() } }

    func dismiss() {
        withAnimation(Motion.swap) { job = nil }
        startNext()
    }

    func apply(_ fix: Problem.Fix) {
        switch fix {
        case .retry(let file):
            let approved = job?.approved
            withAnimation(Motion.swap) { job = nil }
            queue.insert((file, nil, approved), at: 0)
            startNext()
        case .trash(let file):
            NSWorkspace.shared.recycle([file])
            dismiss()
        case .replace(let file, let package):
            guard let connection else { return }
            Task {
                try? await connection.remove(package)
                apply(.retry(file))
            }
        }
    }

    /// Installs after a scan, whatever it found.
    func proceed() {
        guard var approved = job else { return }
        switch approved.step {
        case .clean: break
        case .failed(let problem) where problem.canContinue: break
        default: return
        }
        approved.approved = approved.scanned
        approved.step = .reading
        guard link == .ready, let connection, let details = tvDetails else {
            withAnimation(Motion.swap) { job = nil }
            queue.insert((approved.file, nil, approved.approved), at: 0)
            return
        }
        withAnimation(Motion.swap) { job = approved }
        work = Task { await perform(approved, on: connection, details: details) }
    }

    // MARK: Settings

    func openSettings() { closeHelp(); withAnimation(Motion.swap) { isShowingSettings = true } }
    func closeSettings() { withAnimation(Motion.swap) { isShowingSettings = false } }

    func forgetTV() {
        guard let id = selectedID else { return }
        work?.cancel()
        if let serial = connection?.serial, selected?.host != nil { Task { await ADB.disconnect(serial) } }
        trusted.remove(id)
        homes[id] = nil
        manual.removeAll { $0.id == id }
        UserDefaults.standard.set(Array(trusted), forKey: "known")
        UserDefaults.standard.set(manual.map(\.id), forKey: "addresses")
        UserDefaults.standard.removeObject(forKey: "tv")
        withAnimation(Motion.swap) {
            selectedID = nil
            connection = nil
            apps = []
            appsLoaded = false
            job = nil
            isShowingSettings = false
            link = .searching
        }
        Task { await refreshLink() }
    }

    // MARK: Apps on the TV

    private func loadApps(justInstalled: APKInfo? = nil) async {
        guard let connection, var list = try? await connection.apps(), self.connection == connection else { return }
        let order = apps.map(\.package)
        for i in list.indices {
            list[i].info = list[i].package == justInstalled?.package ? justInstalled
                : apps.first { $0.package == list[i].package && $0.path == list[i].path }?.info ?? InfoCache.read(list[i].path)
        }
        if let justInstalled { list.first { $0.package == justInstalled.package }.map { InfoCache.write(justInstalled, $0.path) } }
        // New apps go first; everything else keeps its place.
        let rank = { (app: TVApp) in
            app.package == justInstalled?.package ? -1 : order.firstIndex(of: app.package) ?? order.count
        }
        list.sort { (rank($0), $0.name.lowercased()) < (rank($1), $1.name.lowercased()) }
        withAnimation(Motion.land) { apps = list; appsLoaded = true }

        for app in list where app.info == nil {
            guard let info = try? await connection.info(for: app), self.connection == connection else { continue }
            InfoCache.write(info, app.path)
            if let i = apps.firstIndex(where: { $0.path == app.path }) {
                withAnimation(Motion.swap) { apps[i].info = info }
            }
        }
    }

    func open(package: String) {
        guard let app = apps.first(where: { $0.package == package }), let connection else { return }
        launchTimer?.cancel()
        withAnimation(Motion.swap) {
            if job?.isActive != true { job = nil }
            isShowingSettings = false
            isShowingHelp = false
            launching = app
        }
        launchTimer = Task {
            do {
                try await connection.open(package)
                try await Task.sleep(for: .seconds(2.2))
            } catch is CancellationError {
                return
            } catch {
                if job == nil {
                    var failed = Job(file: URL(filePath: app.path), origin: nil)
                    failed.step = .failed(Problem("Couldn’t open \(app.name)", "Open it from your TV instead."))
                    withAnimation(Motion.swap) { job = failed }
                }
            }
            withAnimation(Motion.swap) { launching = nil }
            startNext()
        }
    }

    func remove(_ app: TVApp) {
        guard let connection else { return }
        removing.insert(app.package)
        Task {
            defer { removing.remove(app.package) }
            do {
                try await connection.remove(app.package)
                withAnimation(Motion.land) { apps.removeAll { $0.package == app.package } }
                if job?.info?.package == app.package, job?.isActive != true { dismiss() }
            } catch {
                guard job?.isActive != true else { return }
                var failed = Job(file: URL(filePath: app.path), origin: nil)
                failed.step = .failed(Problem("Couldn’t remove \(app.name)", "Remove it in your TV’s settings."))
                withAnimation(Motion.swap) { job = failed }
            }
        }
    }

    #if DEBUG
    /// Puts the window in a given state for screenshots.
    func demo(_ state: String, file: URL?) async {
        tvs = [TV(id: "x", name: "Living Room TV", host: "192.0.2.1", kind: .fire), TV(id: "y", name: "Bedroom", host: "192.0.2.2", kind: .android)]
        selectedID = state == "choose" ? nil : "x"
        appsLoaded = true
        link = switch state {
        case "searching": .searching
        case "choose": .choose
        case "blocked": .blocked
        case "adb": .missingADB
        case "setup", "queued": .setup
        case "approve": .approve
        case "asleep": .asleep
        case "moved": .moved("192.0.2.44")
        case "pair": .pair
        default: .ready
        }
        switch state {
        case "welcome": guide = .welcome; trusted = []; tvs = []; selectedID = nil; link = .searching
        case "steps": guide = .debugging; trusted = []; tvs = []; selectedID = nil; link = .searching
        case "first-search": trusted = []; tvs = []; selectedID = nil; link = .searching
        case "first-approve": trusted = []; link = .approve
        case "adb-loading": link = .missingADB; adbProgress = 0.4
        case "help-off": link = .asleep; answer = .silent; isShowingHelp = true
        case "help-debug": link = .asleep; answer = .closed; isShowingHelp = true
        case "help-approve": link = .approve; isShowingHelp = true
        case "help-search": link = .searching; selectedID = nil; isShowingHelp = true
        case "help-ok": isShowingHelp = true
        case "update": updates.demo(.ready("1.2.0"))
        case "settings-update": updates.demo(.ready("1.2.0")); isShowingSettings = true
        default: break
        }
        guard let file, let info = try? await AppPackage.open(file).info else { return }
        if state == "queued" { queue = [(file, nil, nil)] }
        if state != "empty" { apps = [TVApp(package: info.package, path: "", info: info), TVApp(package: "org.example.player", path: "")] }
        var sample = Job(file: file, origin: nil, info: info)
        switch state {
        case "hover": hover([file])
        case "scanning": protection.demo(.ready, scan: 0.42); sample.step = .scanning; job = sample
        case "opening": job = sample
        case "clean": sample.step = .clean; job = sample
        case "infected": sample.step = .failed(Problem(threat: "Andr.Trojan.Sample-1", file: file)); job = sample
        case "settings": isShowingSettings = true
        case "settings-setup": protection.demo(.settingUp(0.42)); isShowingSettings = true
        case "settings-on": protection.demo(.ready); isShowingSettings = true
        case "settings-failed": protection.demo(.failed); isShowingSettings = true
        case "sending": sample.step = .sending(31_400_000, of: 53_700_000); job = sample
        case "finishing": sample.step = .finishing; job = sample
        case "done": sample.step = .done; job = sample
        case "throw":
            sample = Job(file: file, origin: CGPoint(x: 820, y: 600), info: info, step: .sending(1_000_000, of: 53_700_000))
            try? await Task.sleep(for: .seconds(2))
            withAnimation(Motion.swap) { job = sample }
        case "launching": launching = apps[0]
        case "failed":
            sample.step = .failed(Problem(InstallFailure(code: "INSTALL_FAILED_UPDATE_INCOMPATIBLE", detail: ""), file: file, app: info, tv: nil))
            job = sample
        default: break
        }
    }
    #endif
}

/// A copy nobody else knows about. On the same disk it takes no time or space.
private struct PrivateCopy: Sendable {
    let folder: URL, file: URL

    @concurrent
    static func make(of original: URL) async throws -> PrivateCopy {
        let folder = FileManager.default.temporaryDirectory.appending(path: "Toss-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            let file = folder.appending(path: "app.\(original.pathExtension)")
            try FileManager.default.copyItem(at: original.resolvingSymlinksInPath(), to: file)
            return PrivateCopy(folder: folder, file: file)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw PackageError.unreadable
        }
    }

    func remove() { try? FileManager.default.removeItem(at: folder) }
}

/// Names and artwork by install path, which Android changes on every update.
private enum InfoCache {
    private static func url(_ path: String) -> URL {
        let key = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return .cachesDirectory.appending(path: "Toss/\(key).json")
    }

    static func read(_ path: String) -> APKInfo? {
        (try? Data(contentsOf: url(path))).flatMap { try? JSONDecoder().decode(APKInfo.self, from: $0) }
    }

    static func write(_ info: APKInfo, _ path: String) {
        let url = url(path)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(info).write(to: url)
    }
}
