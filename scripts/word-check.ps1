# 개발용 점검: Microsoft Word(설치되어 있을 때)로 DOCX를 열어 본다.
# 열리는지(망가진 내용이라며 고치려 들면 실패), 쪽 수, 글 일부를 알려 주고 -Pdf를 주면 PDF로 찍어 화면과 견줄 수 있게 한다.
#   powershell -File scripts/word-check.ps1 -Path a.docx [-Pdf out.pdf]
# Word가 없는 컴퓨터(CI)에서는 쓰지 않는다. 결과는 한 줄 JSON.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Pdf = ""
)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$full = Join-Path $env:TEMP ("kodocs-check-" + [guid]::NewGuid().ToString("N") + ".docx")
Copy-Item -LiteralPath (Resolve-Path -LiteralPath $Path).Path -Destination $full
$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  # Documents.Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles, PasswordDocument, PasswordTemplate, Revert,
  #   WritePasswordDocument, WritePasswordTemplate, Format, Encoding, Visible, OpenAndRepair, DocumentDirection, NoEncodingDialog)
  # 고치지 않고(OpenAndRepair=false) 연다: 망가진 파일이면 여기서 오류가 난다
  $doc = $word.Documents.Open($full, $false, $true, $false, "", "", $false, "", "", 0, [Type]::Missing, $false, $false, 0, $true)
  $pages = $doc.ComputeStatistics(2)
  $text = [string]$doc.Content.Text
  if ($Pdf) {
    $pdfFull = [System.IO.Path]::GetFullPath($Pdf)
    $doc.ExportAsFixedFormat($pdfFull, 17)
  }
  $doc.Close(0)
  Write-Output (@{ ok = $true; pages = $pages; text = $text.Substring(0, [Math]::Min(300, $text.Length)) } | ConvertTo-Json -Compress)
} catch {
  Write-Output (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  exit 1
} finally {
  if ($word) { try { $word.Quit(0) } catch {} }
  Remove-Item -LiteralPath $full -Force -ErrorAction SilentlyContinue
}
