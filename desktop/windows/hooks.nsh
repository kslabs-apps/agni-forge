; Installer hooks for the NSIS installer (bundle.windows.nsis.installerHooks in
; desktop/windows/tauri.conf.json). Per user (HKCU), no admin rights: File Explorer's
; "Open in KS Forge" on folders, folder backgrounds and drives, removed on uninstall.
; The DEV variant (identifier com.ks.forge.dev) uses its own key and label, so DEV and PROD
; installed side by side never touch each other's entries.

!macro KSF_SET_KEY
  !ifdef KSF_KEY
    !undef KSF_KEY
  !endif
  !if "${BUNDLEID}" == "com.ks.forge.dev"
    !define KSF_KEY "KSForgeDev"
  !else
    !define KSF_KEY "KSForge"
  !endif
!macroend

!macro KSF_OPEN_HERE ROOT
  WriteRegStr HKCU "Software\Classes\${ROOT}\shell\${KSF_KEY}" "" "Open in ${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\${ROOT}\shell\${KSF_KEY}" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "Software\Classes\${ROOT}\shell\${KSF_KEY}\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" -d "%V"'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro KSF_SET_KEY
  !insertmacro KSF_OPEN_HERE "Directory"
  !insertmacro KSF_OPEN_HERE "Directory\Background"
  !insertmacro KSF_OPEN_HERE "Drive"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro KSF_SET_KEY
  DeleteRegKey HKCU "Software\Classes\Directory\shell\${KSF_KEY}"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\${KSF_KEY}"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\${KSF_KEY}"
!macroend
