package local.toss

/** Something went wrong, in words that say what to do next. */
data class Problem(val title: String, val detail: String, val fix: Fix? = null, val canContinue: Boolean = false) {
    enum class Fix(val label: String) { Retry("Try again"), Replace("Replace") }
}

fun androidVersion(sdk: Int) = when (sdk) {
    in 0..20 -> "4"
    21 -> "5"
    22 -> "5.1"
    23 -> "6"
    24 -> "7"
    25 -> "7.1"
    26 -> "8"
    27 -> "8.1"
    28 -> "9"
    29 -> "10"
    30 -> "11"
    31 -> "12"
    32 -> "12L"
    else -> "${sdk - 20}"
}

fun problem(error: Throwable, name: String, tv: TvDetails): Problem {
    val chip = tv.abis.firstOrNull().orEmpty()
    return when (error) {
        is PackageException -> when (error.reason) {
            PackageException.Reason.WrongChip -> Problem("Wrong version for this TV", "This app is for ${error.abis.sorted().joinToString(" or ")}. Your TV needs $chip.")
            PackageException.Reason.TooOld -> Problem("Your TV is too old for it", "$name needs Android ${androidVersion(error.minSdk)}. Your TV has ${androidVersion(tv.sdk)}.")
            PackageException.Reason.NoSpace -> Problem("Not enough space", "Free up space on this phone, then try again.", Problem.Fix.Retry)
            PackageException.Reason.Unreadable -> Problem("Can’t read this file", "Use an APK, XAPK, APKS or APKM.")
        }
        is ScanException -> when (error.reason) {
            ScanException.Reason.Unknown -> Problem("Nobody has checked this app", "VirusTotal hasn’t seen it before. Nothing was sent to your TV.", canContinue = true)
            ScanException.Reason.PartlyUnknown -> Problem("Part of this app is unchecked", "VirusTotal hasn’t seen all of it. Nothing was sent to your TV.", canContinue = true)
            ScanException.Reason.BadKey -> Problem("VirusTotal refused your key", "Turn scanning off and on in Settings to enter it again.", Problem.Fix.Retry)
            ScanException.Reason.Busy -> Problem("VirusTotal needs a break", "Free keys allow 4 checks a minute.", Problem.Fix.Retry)
            ScanException.Reason.Offline -> Problem("Couldn’t scan this app", "Check your internet connection.", Problem.Fix.Retry)
        }
        is InstallException -> when (val code = error.code) {
            "INSTALL_FAILED_INSUFFICIENT_STORAGE" -> Problem("Your TV is full", "Remove an app from it, then try again.", Problem.Fix.Retry)
            "INSTALL_FAILED_UPDATE_INCOMPATIBLE" -> Problem("Another copy is installed", "Replace it to continue. Its data will be deleted.", Problem.Fix.Replace)
            "INSTALL_FAILED_VERSION_DOWNGRADE" -> Problem("Your TV has a newer version", "Replace it to continue. Its data will be deleted.", Problem.Fix.Replace)
            "INSTALL_FAILED_VERIFICATION_FAILURE", "INSTALL_FAILED_ABORTED", "INSTALL_FAILED_USER_RESTRICTED" ->
                Problem("Your TV blocked it", "Allow the install on your TV, then try again.", Problem.Fix.Retry)
            "INSTALL_FAILED_MISSING_SPLIT" -> Problem("Part of this app is missing", "Get the full bundle as an XAPK or APKS.")
            "INSTALL_FAILED_NO_MATCHING_ABIS" -> Problem("Wrong version for this TV", "Your TV needs $chip.")
            "INSTALL_DATA_FILES" -> Problem("Couldn’t copy the app’s data", "Check your TV has space, then try again.", Problem.Fix.Retry)
            else ->
                if (code.startsWith("INSTALL_PARSE_FAILED") || code == "INSTALL_FAILED_INVALID_APK") Problem("This file is damaged", "Download it again.")
                else Problem("Couldn’t install it", code, Problem.Fix.Retry)
        }
        is AdbException -> Problem("Lost your TV", "Check it’s on, then try again.", Problem.Fix.Retry)
        is java.io.IOException -> Problem("Can’t read this file", "Check your phone has space, then try again.", Problem.Fix.Retry)
        else -> Problem("Can’t read this file", "Download it again.")
    }
}
