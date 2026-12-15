// 使用说明唯一内容源（应用内弹窗、使用说明.pdf、使用说明.html 三处都从这里取，改文案只改这里）
// 文档风格：A4 两页内、中文、无外链、无图；编号章节，配一个可当场手算核对的算例表。
export const HELP_VERSION = '1.0.0';

export const HELP_CSS = `
.hp-wrap{color:#111827;font-size:10.5pt;line-height:1.62;font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;}
.hp-wrap .hp-kicker{font-size:9pt;letter-spacing:.08em;color:#6b7280;text-transform:uppercase;}
.hp-wrap .hp-title{font-size:19pt;font-weight:700;margin:2pt 0 3pt;letter-spacing:-.01em;}
.hp-wrap .hp-sub{font-size:9.5pt;color:#6b7280;margin:0 0 10pt;}
.hp-wrap .hp-meta{border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;padding:5pt 0;margin:0 0 12pt;font-size:9pt;color:#4b5563;display:flex;gap:16pt;flex-wrap:wrap;}
.hp-wrap .hp-meta b{color:#111827;font-weight:600;}
.hp-wrap h2{font-size:11.5pt;font-weight:700;margin:12pt 0 4pt;padding-left:7pt;border-left:3px solid #0a0a0a;}
.hp-wrap h3{font-size:10.5pt;font-weight:600;margin:8pt 0 3pt;color:#111827;}
.hp-wrap p{margin:0 0 5pt;}
.hp-wrap ul,.hp-wrap ol{margin:0 0 5pt;padding-left:15pt;}
.hp-wrap li{margin:0 0 2.5pt;}
.hp-wrap table{width:100%;border-collapse:collapse;margin:5pt 0 9pt;font-size:9.5pt;}
.hp-wrap th,.hp-wrap td{border:1px solid #e5e7eb;padding:3.2pt 5pt;text-align:left;vertical-align:top;}
.hp-wrap th{background:#f7f7f8;font-weight:600;color:#111827;}
.hp-wrap td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;}
.hp-wrap .hp-note{background:#f7f7f8;border-left:3px solid #9ca3af;padding:5pt 8pt;margin:5pt 0 8pt;font-size:9.5pt;color:#374151;}
.hp-wrap .hp-warn{background:#fffbeb;border-left:3px solid #d97706;padding:5pt 8pt;margin:5pt 0 8pt;font-size:9.5pt;color:#92400e;}
.hp-wrap code{background:#f3f4f6;border:1px solid #e5e7eb;border-radius:3px;padding:0 3pt;font-size:9pt;font-family:Consolas,"Courier New",monospace;}
.hp-wrap .hp-break{break-before:page;}
.hp-wrap .hp-foot{margin-top:14pt;border-top:1px solid #e5e7eb;padding-top:6pt;font-size:8.5pt;color:#9ca3af;}
`;

export const HELP_HTML = `
<div class="hp-wrap">
  <div class="hp-kicker">CONTAINERPACK · 集装箱装柜仿真</div>
  <div class="hp-title">使用说明</div>
  <p class="hp-sub">一份清单填进去，算出能装多少件、占几只柜、总重多少，并给一份能发给货代的单文件报告。</p>
  <div class="hp-meta">
    <span>版本 <b>${HELP_VERSION}</b></span>
    <span>免安装 · 双击即用</span>
    <span>全程离线，不联网</span>
    <span>单位：<b>mm / kg</b></span>
  </div>

  <h2>一、五步操作流程</h2>
  <ol>
    <li><b>选柜型</b>：点 20GP / 40GP / 40HQ / 45HC，或「自定义」手改内长内宽内高与门宽门高。最大总重与箱自重可改，可载货重 = 最大总重 − 箱自重，自动跟着走。</li>
    <li><b>填货物清单</b>：在左栏表格逐行填品名、规格、长宽高、单件重、箱数、可堆层数、是否必须置底、是否托盘化、托盘规格；也可点「下载模板」填好 Excel 后「导入 Excel」。<b>不需要填料号</b>——序号由软件自动给，颜色也由软件按行分配，删行加行都不会串色。</li>
    <li><b>确认规则</b>：件间 / 贴壁 / 层间间隙默认 0，顶部作业预留 50mm、门口内侧预留 30mm 默认开着；承压面积比默认 0.6。</li>
    <li><b>点「开始装柜」</b>：四种策略（层铺、块堆、托盘优先、缝隙填充）× 可去重姿态全跑一遍，按件数择优，候选方案列在下方对比表。</li>
    <li><b>看结果 / 出件</b>：三视图（俯视、侧视、可拖拽 3D）核对摆法；「导出装柜清单 Excel」给仓库，「导出报告」出单文件 HTML 发给客户或货代。</li>
  </ol>

  <h2>二、四个可自查的算例（数字可当场手算核对）</h2>
  <p>下面四组都能在 10 秒内算出来，用来确认软件没算错。填一样的数，结果应当一致。</p>
  <table>
    <tr><th style="width:52pt">算例</th><th>输入（柜型 + 单件尺寸 / 重量 / 箱数）</th><th>应得结果</th><th>为什么</th></tr>
    <tr>
      <td>A1 纸箱</td>
      <td>20GP + 600×400×400，12kg，300 件</td>
      <td class="num"><b>225 件</b><br>9×5×5</td>
      <td>长向 5898−30=5868 装 9 列，宽向 2352 装 5 排，高向 (2393−50)=2343 装 5 层；堆高 2000</td>
    </tr>
    <tr>
      <td>A2 托盘</td>
      <td>40HQ + 托盘化货，1200×1000，托上货高 1199，托高 150</td>
      <td class="num"><b>单层 20 托<br>双层 40 托</b></td>
      <td>长向 12032−30=12002 装 10 托，宽向 2352 装 2 托；2×(150+1199)=2698 = 柜内高 2698，故可叠两层</td>
    </tr>
    <tr>
      <td>A3 托盘</td>
      <td>20GP + 托盘化货，1200×1000，托上货高 1100</td>
      <td class="num"><b>8 托</b><br>4×2</td>
      <td>长向 5898−30=5868 只装得下 4 托；2×(150+1100)=2500 &gt; 2393，叠不了第二层</td>
    </tr>
    <tr>
      <td>A4 重货</td>
      <td>20GP + 600×400×400，<b>单件 130kg</b>，300 件</td>
      <td class="num"><b>≤217 件</b><br>受限原因：承重</td>
      <td>可载货重 28280 / 130 ≈ 217 件，先装满 4 层（180 件）再在顶层摆 37 件，顶层允许不满</td>
    </tr>
  </table>
  <div class="hp-note">托盘与散箱两套算法不一样：勾了「托盘化」的行，填的数字按<b>托数</b>算；没勾的行按<b>箱数</b>算。顶部汇总因此分两列：总箱数 / 总托数，两者相加等于总件数。算例 A2 的一道双层，判的是整柜内高（不含顶部作业预留），这是托盘的行规口径。</div>

  <h2 class="hp-break">三、四条硬约束（违反就不算可行方案）</h2>
  <ul>
    <li><b>重货置底</b>：勾了「必须置底」的 SKU 只落在第 1 层；一般货物也不许把重件压在轻件上方——下方支撑件单件重不得小于上方件。</li>
    <li><b>可堆层数</b>：每个 SKU 的竖向连续列高不超过你填的层数，填 1 就是不可叠（易碎、异形件用它）。</li>
    <li><b>承压面积比</b>：上层底面与下层顶面的接触面积 / 上层底面积 ≥ 0.6（默认值，可改）。接触不够就算悬空，不许叠。小箱压在大箱上是允许的（接触比够大），大箱压在小箱上会被拦。</li>
    <li><b>过门校验</b>：每件货的摆放姿态必须满足 宽 ≤ 门宽 且 高 ≤ 门高。装得进柜、过不了门，是最常见的假方案；软件会直接判这个方案不可行，并给三条补救建议：翻倒换姿态 / 拆分成小件 / 换柜型或开顶柜。</li>
  </ul>
  <p><b>承重口径</b>：累计货重不得超过可载货重。超了就只削最上层、且允许顶层不满（不会为了凑整层而少装一整层）。指标条里的「总重」= 货重 + 箱自重，可直接用于 VGM 申报。</p>

  <h2>四、Excel 清单：模板怎么填、报错怎么看</h2>
  <ul>
    <li>点「下载模板」得到一份 xlsx：第 1 行英文表头、第 2 行中文表头（这两行<b>不要删不要改</b>），第 3 行起是数据，模板里自带一行示例，照着改即可。</li>
    <li>模板共 12 列，列序：<b>序号 / 品名 / 规格 / 长 / 宽 / 高 / 单件重 / 箱数 / 可堆层数 / 必须置底 / 托盘化 / 托盘规格</b>。「序号」不填也行，填了导入时也会被忽略（软件按行自动编号）。</li>
    <li>必填：品名、长、宽、高、箱数。可堆层数留空按「不限」处理；必须置底、托盘化填 是/否（也认 Y/N、TRUE/FALSE）。</li>
    <li><b>料号已取消</b>：新模板里没有这一列。同事手里的旧表如果还带着「料号」列，直接导入即可——软件会静默忽略它，不报错、也不参与任何校验。</li>
    <li>数字列可以带单位，<code>600mm</code>、<code>1,200</code>、全角空格都能认。</li>
    <li><b>箱数 / 托数</b>：清单里这一列默认是「箱数」（表头 箱数 / Cartons）；在一行上勾了「托盘化」，界面里这一列立刻变成「托数」（表头 托数 / Pallets），填的数字就按托计。导出的装柜清单 Excel 两列都给，不会搞混。</li>
    <li>导入失败不会只甩一句 parse error，会逐条列出<b>第几行、哪个字段、什么原因</b>，例如「第 7 行「单件重(kg)」= abc，不是数字」。改完再导一次即可。</li>
    <li>托盘化货物的长宽高填<b>货本体的外接尺寸</b>，托高 150mm 由软件自动加，不要把它算进货高。</li>
  </ul>

  <h2>五、颜色、柜门、装载顺序怎么看</h2>
  <ul>
    <li><b>颜色怎么来的</b>：8 色盘按清单行序分配——蓝 <code>#2563eb</code>、橙 <code>#f97316</code>、绿 <code>#16a34a</code>、红 <code>#dc2626</code>、青 <code>#0891b2</code>、紫 <code>#a855f7</code>、黄 <code>#eab308</code>、粉 <code>#db2777</code>，第 9 行起在同一色相上做明度派生。颜色只跟「行」绑定：删掉中间一行，其余行的颜色一个都不变；新加一行拿下一个没用过的颜色。同一规格永远只有一个颜色，层与层之间用细线分隔，不靠深浅区分。这个色号在 3D、俯视、侧视、方案对比表、Excel 装柜清单、报告图例里是同一个。</li>
    <li><b>怎么筛选</b>：默认全彩。点某张 SKU 卡（或 3D 上方图例项、卡片色块）＝高亮该规格：它保持原色加描边，其余规格<b>保留自己的颜色</b>只降到 55% 透明度，不会变成灰。想彻底清场就打开「只看此规格」，其余直接隐藏。点中「柜内 0 件」的规格不会进入筛选，只弹一句「该规格柜内 0 件，未参与本柜」。退出筛选三条路：点工具条上的「显示全部」、再点一次同一张卡、点画布空白处。被选中的卡片有 2px 实心描边和「已筛选」标签，一眼看得出来。</li>
    <li><b>柜门方向</b>：3D 里画了双线门框并标「柜门」，另一端标「柜头」。柜门在右 / 在左只是视角与编号方向，几何坐标不变。</li>
    <li><b>装载顺序</b>：编号从柜头往柜门递增——先塞最里面，最后堵门。装卸工按号倒着装、正着卸即可。</li>
  </ul>
  <div class="hp-warn"><b>45HC 提醒</b>：45 尺高柜内陆拖车常需超限许可，部分航线不收。订舱前先确认，别等装好了才发现走不了。</div>

  <h2>六、口径边界（先说清不做什么）</h2>
  <ul>
    <li>按<b>外接长方体</b>排布。圆柱、异形截面、STEP/OBJ/STL 导入的一律只取外接 box，不做轮廓缺口咬合——真实能多装一点，本工具不吹这个数。</li>
    <li>不做重心偏移、轴荷分配、绑扎加固、温控与危险品隔离计算。</li>
    <li>货物可任意摆放姿态（六种正交姿态）参与择优；若现场只允许一种朝向，在规则里把姿态固定住。</li>
    <li>多柜拆分只做「装满一柜再开下一柜」的贪心拆法，不追求全局最优柜数。</li>
  </ul>

  <p class="hp-foot">ContainerPack · 集装箱装柜仿真 · 单文件离线运行，不联网、不上传任何数据。报告为单文件 HTML，断网双击即可查看与转发。</p>
</div>
`;
