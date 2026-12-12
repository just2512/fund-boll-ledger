/**
 * 数据-上证系列指数-指数总览
 */
var overview = {
  overviewUrl: sseQueryURL + "commonQuery.do?jsonCallBack=?",
  overviewParams: {
    isPagination: false,
    sqlId: "COMMON_SSE_SJ_SZZS_ZDZSJYBBXXX",
  },
  init: function () {
    this.loadEvents();
  },
  loadEvents: function () {
    var _this = this;
    _this.getoverviewList();
  },
  getoverviewList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="6">暂无数据</td></tr>';
    var overviewHtml = "<thead><tr>";
    overviewHtml += '<th class="text-nowrap">指数名称</th>';
    overviewHtml += '<th class="text-nowrap">指数代码</th>';
    overviewHtml += '<th class="text-right">收盘</th>';
    overviewHtml += '<th class="text-right">成交额(亿元)</th>';
    overviewHtml += '<th class="text-right">平均股本(亿股)</th>';
    overviewHtml += '<th class="text-right">静态市盈率</th>';
    overviewHtml += "</tr></thead><tbody>";
    getJSONP({
      type: "post",
      dataType: "jsonp",
      url: _this.overviewUrl,
      data: _this.overviewParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          $(".js_overview .title_lev2 .new_date").html(
            "更新日期：" + dateReplace(data.result[0].TRADE_DATE)
          );

          $.each(data.result, function (k, v) {
            overviewHtml += "<tr>";
            overviewHtml +=
              '<td class="text-nowrap">' +
              v.INDEX_ABBR +
              "</td>"; //指数名称
            overviewHtml += '<td class="text-nowrap">' + v.INDEX_CODE + "</td>"; //指数代码
            overviewHtml += '<td class="text-right">' + v.CLOSE_POINT + "</td>"; //收盘
            overviewHtml += '<td class="text-right">' + v.TRADE_AMT + "</td>"; //成交额
            overviewHtml += '<td class="text-right">' + v.AVG_VOL + "</td>"; //平均股本
            overviewHtml += '<td class="text-right">' + v.PE_RATIO + "</td>"; //静态市盈率
            overviewHtml += "</tr>";
          });
          overviewHtml +=
            '<tr><td colspan="6">样本均价：市价总值/发行股本<br>平均股本（亿股）：总股本/期末样本数<br>静态市盈率：市价总值/上年度年报净利润（除亏损股）<br></td></tr>';
          overviewHtml += "</tbody>";
          $(".js_overview .table").html(overviewHtml);
        } else {
          overviewHtml += emptyTr;
          overviewHtml += "</tbody>";
          $(".js_overview .table").html(overviewHtml);
        }
      },
      errCallback: function () {
        overviewHtml += emptyTr;
        overviewHtml += "</tbody>";
        $(".js_overview .table").html(overviewHtml);
      },
    });
  },
};
if ($(".js_overview").length > 0) {
  overview.init();
}
//数据-上证系列指数-指数总览 END

/**
 * 数据-上证系列指数-重点指数及样本表现
 */
var focus = {
  focusUrl: sseQueryURL + "commonQuery.do?jsonCallBack=?",
  focusParams: {
    isPagination: false,
    sqlId: "COMMON_SSE_SJ_SZZS_ZDZSJYBBXXX",
  },
  init: function () {
    this.loadEvents();
  },
  loadEvents: function () {
    var _this = this;
    _this.getfocusList();
  },
  getfocusList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="10">暂无数据</td></tr>';
    var focusHtml = "<thead><tr>";
    focusHtml += '<th class="text-nowrap">指数名称</th>';
    focusHtml += '<th class="text-nowrap">指数代码</th>';
    focusHtml += '<th class="text-right">样本数量</th>';
    focusHtml += '<th class="text-right">收盘</th>';
    focusHtml += '<th class="text-right">样本均价</th>';
    focusHtml += '<th class="text-right">成交额(亿元)</th>';
    focusHtml += '<th class="text-right">平均股本(亿股)</th>';
    focusHtml += '<th class="text-right">总市值(万亿)</th>';
    focusHtml += '<th class="text-right">占比(%)</th>';
    focusHtml += '<th class="text-right">静态市盈率</th>';
    focusHtml += "</tr></thead><tbody>";
    getJSONP({
      type: "post",
      dataType: "jsonp",
      url: _this.focusUrl,
      data: _this.focusParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          $(".js_focus .new_date").html(
            "更新日期：" + dateReplace(data.result[0].TRADE_DATE)
          );

          $.each(data.result, function (k, v) {
            focusHtml += "<tr>";
            focusHtml +=
              '<td class="text-nowrap">' +
              v.INDEX_ABBR +
              "</td>"; //指数名称
            focusHtml += '<td class="text-nowrap">' + v.INDEX_CODE + "</td>"; //指数代码
            focusHtml += '<td class="text-right">' + v.KIND_NUM + "</td>"; //样本数量
            focusHtml += '<td class="text-right">' + v.CLOSE_POINT + "</td>"; //收盘
            focusHtml += '<td class="text-right">' + v.AVG_PRICE + "</td>"; //样本均价
            focusHtml += '<td class="text-right">' + v.TRADE_AMT + "</td>"; //成交额
            focusHtml += '<td class="text-right">' + v.AVG_VOL + "</td>"; //平均股本
            focusHtml += '<td class="text-right">' + v.TOTAL_VALUE + "</td>"; //总市值
            focusHtml += '<td class="text-right">' + v.VALUE_RATIO + "</td>"; //占比
            focusHtml += '<td class="text-right">' + v.PE_RATIO + "</td>"; //静态市盈率
            focusHtml += "</tr>";
          });
          focusHtml +=
            '<tr><td colspan="10">样本均价：市价总值/发行股本<br>平均股本（亿股）：总股本/期末样本数<br>静态市盈率：市价总值/上年度年报净利润（除亏损股）<br></td></tr>';
          focusHtml += "</tbody>";
          $(".js_focus .table").html(focusHtml);
          $(".js_focus").append(
            '<div class="content_text"></div>'
          );
        } else {
          focusHtml += emptyTr;
          focusHtml += "</tbody>";
          $(".js_focus .table").html(focusHtml);
        }
      },
      errCallback: function () {
        focusHtml += emptyTr;
        focusHtml += "</tbody>";
        $(".js_focus .table").html(focusHtml);
      },
    });
  },
};
if ($(".js_focus").length > 0) {
  focus.init();
}
//数据-上证系列指数-重点指数及样本表现 END

/**
 * 数据-上证系列指数-指数列表
 */
var indexlist = {
  indexlistUrl: sseQueryURL + "commonSoaQuery.do?jsonCallBack=?",
  indexlistParams: {
    isPagination: false,
    sqlId: "DB_SZZSLB_ZSLB",
  },
  indexlistTypeOption: [
    { value: "规模指数", name: "规模指数" },
    { value: "行业指数", name: "行业指数" },
    { value: "风格指数", name: "风格指数" },
    { value: "主题指数", name: "主题指数" },
    { value: "策略指数", name: "策略指数" },
    { value: "债券指数", name: "债券指数" },
    { value: "基金指数", name: "基金指数" },
    { value: "商品指数", name: "商品指数" },
    { value: "衍生品指数", name: "衍生品指数" },
    { value: "其他指数", name: "其他指数" },
    { value: "定制指数", name: "定制指数" },
    { value: "海外指数", name: "海外指数" },
    { value: "股息点指数", name: "股息点指数" },
  ],
  init: function () {
    this.loadEvents();
  },
  loadEvents: function () {
    var _this = this;
    //下拉框数据渲染
    bootstrapSelect({
      method: function () {
        //会员类型数据渲染
        $(".js_indexlistType .selectpicker")
          .html(addSelectOption(_this.indexlistTypeOption))
          .selectpicker("refresh")
          .selectpicker("render");
        //下拉框改变触发查询
        $(".js_indexlistType .selectpicker").on(
          "changed.bs.select",
          function (e) {
            _this.setindexlistParams();
          }
        );
      },
    });
    //点击搜索、回车触发查询
    triggerSearch(_this.setindexlistParams);
    //初始加载
    _this.getindexlistList();
  },
  setindexlistParams: function () {
    var _this = indexlist;
    var indexlistType = $(".js_indexlistType .selectpicker").val()
      ? $(".js_indexlistType .selectpicker").val()
      : "规模指数";
    _this.getindexlistList(1);
  },
  getindexlistList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="7">暂无数据</td></tr>';
    var indexlistHtml = "<thead><tr>";
    indexlistHtml += '<th class="text-nowrap">指数名称</th>';
    indexlistHtml += '<th class="text-nowrap">指数代码</th>';
    indexlistHtml += '<th class="text-nowrap">基准日期</th>';
    indexlistHtml += '<th class="text-right">基准点数</th>';
    indexlistHtml += '<th class="text-right">成份股数量</th>';
    indexlistHtml += '<th class="text-right">成份股总股本数(亿股)</th>';
    indexlistHtml += "<th>相关收益指数</th>";
    indexlistHtml += "</tr></thead><tbody>";
    getJSONP({
      type: "post",
      url: _this.indexlistUrl,
      data: _this.indexlistParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          var isValue = false; //是否有值
          var indexlistType = $(".js_indexlistType .selectpicker").val()
            ? $(".js_indexlistType .selectpicker").val()
            : "规模指数";
          $.each(data.result, function (k, v) {
            var hn_Link = "";
            hn_Link += v.nIndexCode ? v.nIndexCode + "（净收益指数）" : "";
            hn_Link += v.tIndexCode ? v.tIndexCode + "（全收益）" : "";
            if (v.indicsSeqDesc == indexlistType) {
              isValue = true;
              indexlistHtml += "<tr>";
              if (v.indexCode != "") {
                indexlistHtml +=
                  '<td class="text-nowrap"><a href="/market/sseindex/indexlist/basic/index.shtml?COMPANY_CODE=' +
                  v.indexCode +
                  "&INDEX_Code=" +
                  v.indexCode +
                  '&type=1" target="_blank">' +
                  v.indexName +
                  '</a></td>'; //价格指数名称
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  v.indexCode +
                  '</td>'; //价格指数代码
              } else if (v.tIndexCode != "") {
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  v.tIndexName +
                  '</td>'; //全收益指数名称
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  v.tIndexCode +
                  '</td>'; //全收益指数代码
              } else if (v.nIndexCode != "") {
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  v.nIndexName +
                  '</td>'; //净收益指数名称
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  v.nIndexCode +
                  '</td>'; //净收益指数代码
              } else {
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  '-' +
                  '</td>';
                indexlistHtml +=
                  '<td class="text-nowrap">' +
                  '-' +
                  '</td>';
              }

              indexlistHtml +=
                '<td class="text-nowrap">' +
                (v.indexBaseDay ? v.indexBaseDay : "-") +
                "</td>"; //基准日期
              indexlistHtml +=
                '<td class="text-right">' +
                (v.indexBasePoint ? v.indexBasePoint : "-") +
                "</td>"; //基准点数
              indexlistHtml +=
                '<td class="text-right">' +
                (v.numOfStockes ? v.numOfStockes : "-") +
                "</td>"; //成份股数量
              indexlistHtml +=
                '<td class="text-right">' +
                (v.issueVolumn && !isNaN(v.issueVolumn)
                  ? parseFloat(v.issueVolumn).toFixed(2)
                  : "-") +
                "</td>"; //成份股总股本数
              indexlistHtml += '<td class="text-nowrap">' + hn_Link + "</td>"; //相关收益指数
              indexlistHtml += "</tr>";
            }
          });
          if (isValue) {
            indexlistHtml += "</tbody>";
            $(".js_indexlist .table").html(indexlistHtml);
          } else {
            indexlistHtml += emptyTr;
            indexlistHtml += "</tbody>";
            $(".js_indexlist .table").html(indexlistHtml);
          }
        } else {
          indexlistHtml += emptyTr;
          indexlistHtml += "</tbody>";
          $(".js_indexlist .table").html(indexlistHtml);
        }
      },
      errCallback: function () {
        indexlistHtml += emptyTr;
        indexlistHtml += "</tbody>";
        $(".js_indexlist .table").html(indexlistHtml);
      },
    });
  },
};
if ($(".js_indexlist").length > 0) {
  indexlist.init();
}
//数据-上证系列指数-指数列表 END

/**
 * 数据-指数行情-指数行情
 */
var quotation = {
  quotationUrl: sseQueryURL + "commonSoaQuery.do?jsonCallBack=?",
  quotationParams: {
    isPagination: false,
    sqlId: "DB_SZZSLB_ZSLB",
  },
  quotationTypeOption: [
    { value: "规模指数", name: "规模指数" },
    { value: "行业指数", name: "行业指数" },
    { value: "风格指数", name: "风格指数" },
    { value: "主题指数", name: "主题指数" },
    { value: "策略指数", name: "策略指数" },
    { value: "债券指数", name: "债券指数" },
    { value: "基金指数", name: "基金指数" },
    { value: "商品指数", name: "商品指数" },
    { value: "衍生品指数", name: "衍生品指数" },
    { value: "其他指数", name: "其他指数" },
    { value: "定制指数", name: "定制指数" },
    { value: "海外指数", name: "海外指数" },
    { value: "股息点指数", name: "股息点指数" },
  ],
  init: function () {
    this.loadEvents();
  },
  loadEvents: function () {
    var _this = this;
    //下拉框数据渲染
    bootstrapSelect({
      method: function () {
        //会员类型数据渲染
        $(".js_quotationType .selectpicker")
          .html(addSelectOption(_this.quotationTypeOption))
          .selectpicker("refresh")
          .selectpicker("render");
        //下拉框改变触发查询
        $(".js_quotationType .selectpicker").on(
          "changed.bs.select",
          function (e) {
            _this.setquotationParams();
          }
        );
      },
    });
    //点击搜索、回车触发查询
    triggerSearch(_this.setquotationParams);
    //初始加载
    _this.getquotationList();
  },
  setquotationParams: function () {
    var _this = quotation;
    var quotationType = $(".js_quotationType .selectpicker").val()
      ? $(".js_quotationType .selectpicker").val()
      : "规模指数";
    _this.getquotationList(1);
  },
  getquotationList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="9">暂无数据</td></tr>';
    var quotationHtml = "<thead><tr>";
    quotationHtml += '<th class="text-nowrap">指数名称</th>';
    quotationHtml += '<th class="text-nowrap">指数代码</th>';
    quotationHtml += '<th class="text-right">前收</th>';
    quotationHtml += '<th class="text-right">开盘</th>';
    quotationHtml += '<th class="text-right">最高</th>';
    quotationHtml += '<th class="text-right">最低</th>';
    quotationHtml += '<th class="text-right">最新</th>';
    quotationHtml += '<th class="text-right">涨跌%</th>';
    quotationHtml += '<th class="text-nowrap">收益行情</th>';
    quotationHtml += "</tr></thead><tbody>";
    getJSONP({
      type: "post",
      dataType: "jsonp",
      url: _this.quotationUrl,
      data: _this.quotationParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          var isValue = false,
            dataCode = [],
            indexCode = {}; //是否有值
          var quotationType = $(".js_quotationType .selectpicker").val()
            ? $(".js_quotationType .selectpicker").val()
            : "规模指数";
          $.each(data.result, function (k, v) {
            if (v.indicsSeqDesc == quotationType) {
              isValue = true;
              var code = v.indexCode
                ? v.indexCode
                : v.ifIndexCode
                ? v.ifIndexCode
                : "";
              dataCode.push(code);
              indexCode[code] = v.tIndexCode + "," + v.nIndexCode;
            }
          });
          if (isValue) {
            requestNum++;
            showLoading();
            $.ajax({
              type: "post",
              dataType: "jsonp",
              url: hq_queryUrl + "/v1/csip/list/self/" + dataCode.join("_"),
              data: {
                select: "prev_close,open,high,low,last,chg_rate,code,name",
              },
              jsonp: "callback",
              timeout: 5000,
              success: function (hqData) {
                if (hqData && hqData.list && hqData.list.length > 0) {
                  var _nowTime =
                    ("" + hqData.time).length == 5
                      ? "0" + hqData.time
                      : "" + hqData.time;
                  var _sysDateTime = hqData.date + "" + _nowTime;
                  _sysDateTime =
                    _sysDateTime.substring(0, 4) +
                    "年" +
                    _sysDateTime.substring(4, 6) +
                    "月" +
                    _sysDateTime.substring(6, 8) +
                    "日 " +
                    _sysDateTime.substring(8, 10) +
                    ":" +
                    _sysDateTime.substring(10, 12) +
                    ":" +
                    _sysDateTime.substring(12);
                  $(".js_quotation .new_date").html(
                    _sysDateTime + " 上证指数行情"
                  );

                  $.each(hqData.list, function (k, v) {
                    quotationHtml += "<tr>";
                    quotationHtml +=
                      '<td class="text-nowrap"><a href="/market/sseindex/indexlist/basic/index.shtml?COMPANY_CODE=' +
                      v[6] +
                      "&INDEX_Code=" +
                      v[6] +
                      '&type=1" target="_blank">' +
                      v[7] +
                      "</a></td>"; //指数名称
                    quotationHtml +=
                      '<td class="text-nowrap">' + v[6] + "</td>"; //指数代码
                    quotationHtml +=
                      '<td class="text-right">' + v[0].toFixed(2) + "</td>"; //前收
                    quotationHtml +=
                      '<td class="text-right">' + v[1].toFixed(2) + "</td>"; //开盘
                    quotationHtml +=
                      '<td class="text-right">' + v[2].toFixed(2) + "</td>"; //最高
                    quotationHtml +=
                      '<td class="text-right">' + v[3].toFixed(2) + "</td>"; //最低
                    quotationHtml +=
                      '<td class="text-right">' + v[4].toFixed(2) + "</td>"; //最新
                    quotationHtml +=
                      '<td class="text-right">' + v[5].toFixed(2) + "</td>"; //涨跌%
                    quotationHtml += '<td class="text-nowrap">';
                    var tIndexCode = indexCode[v[6]].split(",")[0],
                      nIndexCode = indexCode[v[6]].spli
/* truncated: first 20KB of raw/sse_search_sseIndex_2021.js */
