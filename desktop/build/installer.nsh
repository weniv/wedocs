; electron-builder가 설치 프로그램에 끼워 넣는 스크립트 (nsis.include 기본 자리: desktop/build/installer.nsh)
;
; 옛 HWP(.hwp)는 '연결 프로그램' 목록에만 wedocs를 올린다.
; fileAssociations에 넣으면 .hwp의 기본값(HKCU\Software\Classes\.hwp 의 "")을 wedocs로 바꿔
; 한글의 기본 연결을 빼앗으므로, 기본값은 건드리지 않고 OpenWithProgids에 이름만 더한다.
; 그러면 탐색기 오른쪽 클릭 > 연결 프로그램에 wedocs가 나오고, 두 번 누르면 여전히 한글이 연다.

!define KODOCS_HWP_PROGID "kr.weniv.wenote.kodocs.hwp"

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}" "" "HWP 문서"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}\shell\open" "" "Open with ${PRODUCT_NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.hwp\OpenWithProgids" "${KODOCS_HWP_PROGID}"
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, i 0, i 0)"
!macroend

!macro customUnInstall
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.hwp\OpenWithProgids" "${KODOCS_HWP_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${KODOCS_HWP_PROGID}"
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, i 0, i 0)"
!macroend
