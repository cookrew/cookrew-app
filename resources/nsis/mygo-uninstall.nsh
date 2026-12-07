; THE MYGO APP'S WINDOWS UNINSTALL (W6, native/WINDOWS-W6.md). Included only by the MyGo
; build (scripts/dist-windows-mygo.mjs: -c.nsis.include=resources/nsis/mygo-uninstall.nsh);
; the Electron installer that 0.7.x ships never reads this file.
;
; The MyGo app claims cookrew:// and cookrew-machine:// at launch by writing
; HKCU\Software\Classes\<scheme> (native/url_schemes.go, W2). Uninstalling takes those keys
; away — only when the scheme still opens THIS install's exe, so another app's claim, or
; another copy of Cookrew's, is left alone. An update runs the old uninstaller with
; --updated: the keys stay, and the new app claims them again when it starts.

!macro cookrewForgetScheme SCHEME ID
  Push $0
  Push $1
  Push $2
  Push $3
  ReadRegStr $0 HKCU "Software\Classes\${SCHEME}\shell\open\command" ""
  ; Quoted, as the app writes it: "<INSTDIR>\Cookrew.exe" "%1" (StrCmp ignores case, as Windows paths do).
  StrCpy $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  StrLen $2 $1
  StrCpy $3 $0 $2
  StrCmp $3 $1 cookrew_forget_${ID} 0
  ; Unquoted, in case a writer left the quotes off.
  StrCpy $1 '$INSTDIR\${APP_EXECUTABLE_FILENAME}'
  StrLen $2 $1
  StrCpy $3 $0 $2
  StrCmp $3 $1 cookrew_forget_${ID} cookrew_keep_${ID}
  cookrew_forget_${ID}:
    DeleteRegKey HKCU "Software\Classes\${SCHEME}"
  cookrew_keep_${ID}:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro cookrewForgetScheme "cookrew" "app"
    !insertmacro cookrewForgetScheme "cookrew-machine" "machine"
  ${endIf}
!macroend
