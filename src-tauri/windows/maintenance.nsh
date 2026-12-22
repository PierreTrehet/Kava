; A silent Kava update must never ask NSIS to terminate another running instance.
; Only Kava's confirmed, signed, per-user upgrade passes /KAVA_BACKGROUND.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent}
    Push $0
    Push $1
    ClearErrors
    ${GetOptions} $InstallerArgs "/KAVA_BACKGROUND" $0
    ${IfNot} ${Errors}
      StrCpy $1 0
      kava_wait_for_exit:
        System::Call 'kernel32::CreateFileW(w "$LOCALAPPDATA\Kava\updates.session", i 0xC0000000, i 0, p 0, i 3, i 0x80, p 0) p .r0'
        IntCmp $0 -1 kava_retry kava_exclusive kava_exclusive
      kava_retry:
        IntOp $1 $1 + 1
        IntCmp $1 25 kava_skip 0 kava_skip
        Sleep 200
        Goto kava_wait_for_exit
      kava_skip:
        SetErrorLevel 2
        Abort
      kava_exclusive:
        ; Leave the exclusive handle open until the installer process exits.
        Sleep 150
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  ${EndIf}
!macroend
