import Foundation
import TossCore

/// Something went wrong, in words that say what to do next.
struct Problem: Equatable {
    enum Fix: Equatable { case retry(URL), replace(URL, package: String), trash(URL) }
    var title: String
    var detail: String
    var fix: Fix?
    /// Lets the person overrule the scanner, which can be wrong.
    var canContinue = false

    init(_ title: String, _ detail: String, fix: Fix? = nil) {
        self.title = title
        self.detail = detail
        self.fix = fix
    }

    init(threat: String, file: URL) {
        self.init("Malware found", "It matches \(threat). Nothing was sent to your TV.", fix: .trash(file))
        canContinue = true
    }

    init(_ error: any Error, file: URL, app: APKInfo?, tv: TVDetails?) {
        let name = app?.label ?? file.deletingPathExtension().lastPathComponent
        let replace = app.map { Fix.replace(file, package: $0.package) }
        switch error {
        case PackageError.wrongChip(let needs):
            self.init(
                "Wrong version for this TV",
                "This file is for \(needs.sorted().joined(separator: " or ")). Look for \(tv?.abis.first ?? "armeabi-v7a").")
        case PackageError.tooOld(let needs):
            self.init(
                "\(name) needs Android \(TVDetails.androidVersion(needs))",
                "Your TV has Android \(TVDetails.androidVersion(tv?.sdk ?? 0)). Look for an older version.")
        case ScanError.incomplete:
            self.init("Couldn’t check all of it", "Parts of this app can’t be scanned.")
            canContinue = true
        case is ScanError:
            self.init("Couldn’t scan this app", "Try again, or turn off scanning in Settings.", fix: .retry(file))
        case PackageError.noSpace:
            self.init("Not enough space", "Free up space on this Mac, then try again.", fix: .retry(file))
        case PackageError.encrypted:
            self.init("This bundle is locked", "Get the app as an APK or XAPK instead.")
        case is PackageError, is ZipError:
            self.init("Can’t read this file", "Download it again.")
        case let failure as InstallFailure:
            switch failure.code {
            case "INSTALL_FAILED_INSUFFICIENT_STORAGE":
                self.init("Your TV is full", "Remove an app below, then try again.", fix: .retry(file))
            case "INSTALL_FAILED_UPDATE_INCOMPATIBLE":
                self.init("Another copy is installed", "Replace it to continue. Its data will be deleted.", fix: replace)
            case "INSTALL_FAILED_VERSION_DOWNGRADE":
                self.init("Your TV has a newer version", "Replace it to continue. Its data will be deleted.", fix: replace)
            case "INSTALL_FAILED_VERIFICATION_FAILURE", "INSTALL_FAILED_ABORTED", "INSTALL_FAILED_USER_RESTRICTED":
                self.init("Your TV blocked it", "Allow the install on your TV, then try again.", fix: .retry(file))
            case "INSTALL_FAILED_MISSING_SPLIT":
                self.init("Part of this app is missing", "Get the full bundle as an XAPK or APKS.")
            case "INSTALL_FAILED_NO_MATCHING_ABIS":
                self.init("Wrong version for this TV", "Look for \(tv?.abis.first ?? "armeabi-v7a").")
            case let code where code.hasPrefix("INSTALL_PARSE_FAILED") || code == "INSTALL_FAILED_INVALID_APK":
                self.init("This file is damaged", "Download it again.")
            case "DATA_FILES":
                self.init("Couldn’t copy the app’s data", "Check your TV has space, then try again.", fix: .retry(file))
            default:
                self.init("Couldn’t install \(name)", failure.code, fix: .retry(file))
            }
        default:
            self.init("Lost your TV", "Check it’s on, then try again.", fix: .retry(file))
        }
    }
}
