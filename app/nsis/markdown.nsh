!define MARKDOWN_PROG_ID "app.scribli.desktop.markdown"
!define MARKDOWN_COMMAND '"$INSTDIR\${PRODUCT_FILENAME}.exe" --scribli-markdown "%1"'

!macro RegisterMarkdownOpenWith
    # Advertise the editor without taking over the user's default application.
    WriteRegStr SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROG_ID}" "" "Scribli Markdown"
    WriteRegStr SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROG_ID}\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
    WriteRegStr SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROG_ID}\shell\open\command" "" '${MARKDOWN_COMMAND}'
    WriteRegNone SHELL_CONTEXT "Software\Classes\.md\OpenWithProgids" "${MARKDOWN_PROG_ID}"
    WriteRegNone SHELL_CONTEXT "Software\Classes\.markdown\OpenWithProgids" "${MARKDOWN_PROG_ID}"
    WriteRegNone SHELL_CONTEXT "Software\Classes\.mdown\OpenWithProgids" "${MARKDOWN_PROG_ID}"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro UnregisterMarkdownOpenWith
    Push $R9
    ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROG_ID}\shell\open\command" ""
    ${If} $R9 == '${MARKDOWN_COMMAND}'
        DeleteRegValue SHELL_CONTEXT "Software\Classes\.md\OpenWithProgids" "${MARKDOWN_PROG_ID}"
        DeleteRegValue SHELL_CONTEXT "Software\Classes\.markdown\OpenWithProgids" "${MARKDOWN_PROG_ID}"
        DeleteRegValue SHELL_CONTEXT "Software\Classes\.mdown\OpenWithProgids" "${MARKDOWN_PROG_ID}"
        DeleteRegKey SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROG_ID}"
        System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    ${EndIf}
    Pop $R9
!macroend
