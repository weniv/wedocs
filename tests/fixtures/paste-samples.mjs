// 다른 프로그램이 클립보드에 넣는 HTML의 모양을 본뜬 붙여넣기 표본 (구글 문서·Word·Excel·한글 모양). 실제 문서 내용은 없다.
// 독립 검토(2026-11-10)가 재현에 쓴 것을 옮겼다. scripts/shell-check.mjs가 Word 문서에 붙여 저장 결과를 본다.
export const PASTE_SAMPLES = {
  google_list: `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;color:#000000;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;">구글 항목 하나</span></p></li><li dir="ltr" style="list-style-type:disc;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation"><span style="font-size:11pt;font-weight:700;">구글 항목 둘</span></p></li></ul></b>`,
  word_table: `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><style>p.MsoNormal{margin:0cm;font-size:10.0pt}</style></head><body lang=KO><!--StartFragment--><p class=MsoNormal><b><span lang=EN-US>Word 굵게</span></b><span lang=EN-US> 보통</span></p>
<table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0 style='border-collapse:collapse;border:none;mso-border-alt:solid windowtext .5pt'>
 <tr>
  <td width=301 valign=top style='width:225.4pt;border:solid windowtext 1.0pt;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal><span>칸1</span></p>
  </td>
  <td width=301 valign=top style='width:225.4pt;border:solid windowtext 1.0pt;border-left:none;background:#FFFF00;padding:0cm 5.4pt 0cm 5.4pt'>
  <p class=MsoNormal><span>칸2</span></p>
  </td>
 </tr>
</table>
<p class=MsoNormal><span>표 뒤</span></p><!--EndFragment--></body></html>`,
  word_list: `<p class=MsoListParagraphCxSpFirst style='margin-left:20.0pt;text-indent:-20.0pt;mso-list:l0 level1 lfo1'><!--[if !supportLists]--><span lang=EN-US><span style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><!--[endif]--><span>워드 번호</span></p>`,
  nested_list: `<ul><li>가<ul><li>가-1</li><li>가-2</li></ul></li><li>나</li></ul><ol start="3"><li>셋</li><li>넷</li></ol>`,
  merged_table: `<table border="1"><tr><td rowspan="2" style="background:#ff0000">합친세로</td><td colspan="2">합친가로</td></tr><tr><td>b</td><td>c</td></tr></table>`,
  excel: `<html><head><style>.xl65{border:.5pt solid windowtext;background:#FFC000;color:red;font-weight:700}</style></head><body><!--StartFragment--><table border=0 cellpadding=0 cellspacing=0 width=144 style='border-collapse:collapse;width:108pt'><col width=72 span=2><tr height=18><td class=xl65 height=18 width=72>엑셀1</td><td class=xl65 width=72>엑셀2</td></tr><!--EndFragment--></table></body></html>`,
  plain_paras: `<p>평범 하나</p><p>평범 둘</p><p>평범 셋</p>`,
  hangul_like: `<P CLASS=HStyle0 STYLE='font-family:"함초롬바탕";'><SPAN STYLE='font-weight:"bold";color:#ff0000'>한글굵게</SPAN><SPAN> 보통</SPAN></P>`,
};
