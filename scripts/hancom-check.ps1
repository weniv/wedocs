# 개발용 점검: 한컴오피스 한글(설치되어 있을 때)로 HWPX를 열어 본다.
# 열리는지, 쪽 수, 글 일부를 알려 주고 -Pdf를 주면 PDF로 찍어 화면과 견줄 수 있게 한다.
#   powershell -File scripts/hancom-check.ps1 -Path a.hwpx [-Pdf out.pdf]
# 한글이 없는 컴퓨터(CI)에서는 쓰지 않는다. 결과는 한 줄 JSON.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Pdf = ""
)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# 한글 자동화는 어떤 경로(공백·한글이 섞인 폴더 등)에서 묻는 창을 띄우고 멈출 때가 있어, 임시 폴더의 ASCII 이름 사본을 연다
$full = Join-Path $env:TEMP ("kodocs-check-" + [guid]::NewGuid().ToString("N") + ".hwpx")
Copy-Item -LiteralPath (Resolve-Path -LiteralPath $Path).Path -Destination $full
$hwp = $null
try {
  $hwp = New-Object -ComObject HWPFrame.HwpObject

  $opened = $hwp.Open($full, "HWPX", "")
  if (-not $opened) { Write-Output (@{ ok = $false; error = "open failed" } | ConvertTo-Json -Compress); exit 1 }
  $pages = $hwp.PageCount
  $text = [string]$hwp.GetTextFile("TEXT", "")
  if ($Pdf) {
    $pdfFull = [System.IO.Path]::GetFullPath($Pdf)
    $hwp.SaveAs($pdfFull, "PDF", "") | Out-Null
  }
  Write-Output (@{ ok = $true; pages = $pages; text = $text.Substring(0, [Math]::Min(300, $text.Length)) } | ConvertTo-Json -Compress)
} catch {
  Write-Output (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  exit 1
} finally {
  if ($hwp) { try { $hwp.Clear(1) | Out-Null; $hwp.Quit() } catch {} }
  Remove-Item -LiteralPath $full -Force -ErrorAction SilentlyContinue
}
