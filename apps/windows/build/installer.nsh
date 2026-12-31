; What electron-builder's uninstaller leaves behind: a copy of the installer, and file types that point at nothing.
!macro forgetType EXT
  ReadRegStr $R0 HKCU "Software\Classes\.${EXT}" ""
  ${if} $R0 == "Android app"
    DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
  ${endIf}
!macroend

!macro customUnInstall
  RMDir /r "$LOCALAPPDATA\toss-updater"
  !insertmacro forgetType "apk"
  !insertmacro forgetType "apks"
  !insertmacro forgetType "xapk"
  !insertmacro forgetType "apkm"
!macroend
