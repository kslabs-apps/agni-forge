; Installer hooks for the NSIS installer (bundle.windows.nsis.installerHooks in
; desktop/windows/tauri.conf.json). Per user (HKCU), no admin rights: File Explorer's
; "Open in Agni Forge" on folders, folder backgrounds and drives, removed on uninstall.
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

; FG-029: up to 0.5.0 the app was installed as "KS Forge". Windows tracks a per-user install by its
; product name, so under the new name it would stay as a second copy. Before the new files are
; copied, the old copy's own uninstaller removes it (program files, shortcuts, its entry under
; Installed apps). It keeps settings and data: without its window the uninstaller never deletes
; them, and they belong to the identifier (com.ks.forge), not to the name.
;  - Only the copy in its default folder, and only that exact uninstaller. Anything else is left alone.
;  - The production installer only: for another identifier (DEV) this macro is empty.
;  - An old app that still runs is asked about first, as for any update; on its own the silent
;    uninstaller would end it, with the commands in its terminals, without a word.
;  - `_?=` runs the uninstaller in place. Without it, it copies itself to a temporary folder and
;    returns at once, and ExecWait would not wait. In place it cannot delete itself, so its file and
;    the empty folder go afterwards.
;  - When it fails, the new version is installed all the same.
!macro NSIS_HOOK_PREINSTALL
  !if "${BUNDLEID}" == "com.ks.forge"
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\KS Forge" "UninstallString"
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 "" 1
      StrCpy $0 $0 -1
    ${EndIf}
    ${If} $0 == "$LOCALAPPDATA\KS Forge\uninstall.exe"
    ${AndIf} ${FileExists} "$LOCALAPPDATA\KS Forge\uninstall.exe"
      !insertmacro CheckIfAppIsRunning "$LOCALAPPDATA\KS Forge\ks-forge.exe" "KS Forge"
      ClearErrors
      ExecWait '"$LOCALAPPDATA\KS Forge\uninstall.exe" /S _?=$LOCALAPPDATA\KS Forge' $2
      ${IfNot} ${Errors}
      ${AndIf} $2 = 0
        Delete "$LOCALAPPDATA\KS Forge\uninstall.exe"
        RMDir "$LOCALAPPDATA\KS Forge"
      ${EndIf}
    ${EndIf}
    ClearErrors
  !endif
!macroend
