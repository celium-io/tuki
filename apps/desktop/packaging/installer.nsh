; Never let the installer terminate an active session, including another profile.
!macro customCheckAppRunning
  ${If} ${isUpdated}
    StrCpy $1 100
    ${Do}
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
      ${If} $0 != 0
        ${ExitDo}
      ${EndIf}
      Sleep 200
      IntOp $1 $1 - 1
    ${LoopUntil} $1 == 0
  ${EndIf}
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
  ${If} $0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close all Tuki windows and try again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

; Keep the per-user installer. Register one optional page before its progress page.
!ifndef BUILD_UNINSTALLER
  Page custom ContextReviewPage ContextReviewLeave

  !macro customHeader
    !include nsDialogs.nsh
    Var contextCheckbox
    Var contextReview

    Function ContextReviewPage
      ; A manually started upgrade need not have an --updated flag.
      ${If} ${Silent}
      ${OrIf} ${isUpdated}
      ${OrIf} $perUserInstallationFolder != ""
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Agent contexts" "Choose what happens when you first open Tuki."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateCheckbox} 0 8u 100% 14u "Unify agent contexts"
      Pop $contextCheckbox
      ${NSD_Uncheck} $contextCheckbox
      ${NSD_CreateLabel} 12u 28u -12u 42u "Review which skills, instructions and memories to share with your agents. Nothing is imported until you confirm in Tuki. You can also start later in Settings."
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function ContextReviewLeave
      ${NSD_GetState} $contextCheckbox $contextReview
    FunctionEnd
  !macroend

  !macro customInstall
    ${If} $contextReview == ${BST_CHECKED}
      ; Only the installed app consumes this empty directory. No profile changes here.
      ClearErrors
      CreateDirectory "$INSTDIR\resources\review-contexts.pending"
      ${If} ${Errors}
        MessageBox MB_OK|MB_ICONINFORMATION "Open Context Unifier in Tuki Settings to review your contexts."
      ${EndIf}
    ${EndIf}
  !macroend
!endif
