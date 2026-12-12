/**
 *基金专栏
 */

// 时间格式化
function dateReplace(str, date) {
  if (str && str != "-") {
    return date
      ? "(" +
      date.substring(0, 4) +
      "-" +
      date.substring(4, 6) +
      "-" +
      date.substring(6) +
      ")"
      : "-";
  } else {
    return "";
  }
}

/**
 * 【官网】ETF列表
 * TAB分类
 */
var tab = {
  /**
   * tab入口函数
   */
  main: function () {
    let str_nav = '<button type="button" value="01,03,08,09,31" data-type="1" class="btn btn-primary btn-sm">主动股票ETF</button>';
    let str_tab_0 =
      '<button type="button" value="01" data-type="0" class="btn btn-primary btn-sm">单市场股票（沪）ETF</button>' +
      '<button type="button" value="03" data-type="0" class="btn btn-light btn-sm">跨市场股票（沪深京）ETF</button>' +
      '<button type="button" value="08" data-type="0" class="btn btn-light btn-sm">跨市场股票（沪港深京）ETF</button>' +
      '<button type="button" value="09" data-type="0" class="btn btn-light btn-sm">单市场股票（科创板）ETF</button>' +
      '<button type="button" value="31" data-type="0" class="btn btn-light btn-sm">跨市场股票（含科创板）ETF</button>';
    let str_tab_1 =
      '<button type="button" value="02" data-type="0" class="btn btn-primary btn-sm">单市场债券（沪）ETF</button>' +
      '<button type="button" value="36" data-type="0" class="btn btn-light btn-sm" style="display:none">跨市场债券（银行间）ETF</button>' +
      '<button type="button" value="37" data-type="0" class="btn btn-light btn-sm">现金申赎类债券ETF</button>' + 
      '<button type="button" value="32" data-type="0" class="btn btn-light btn-sm">跨市场债券（沪深）ETF</button>';
    let str_tab_2 =
      '<button type="button" value="33" data-type="0" class="btn btn-primary btn-sm">跨境ETF</button>' +
      '<button type="button" value="34" data-type="0" class="btn btn-light btn-sm" style="display:none">多市场跨境ETF（日内回转）</button>' +
      '<button type="button" value="35" data-type="0" class="btn btn-light btn-sm" style="display:none">多市场跨境ETF（非日内回转）</button>';
    let str_tab_3 =
      '<button type="button" value="38" data-type="0" class="btn btn-primary btn-sm" style="display:none">商品期货ETF</button>' +
      '<button type="button" value="06" data-type="0" class="btn btn-primary btn-sm">黄金ETF</button>';

    $('.tab_main .tab_content:eq(0)').html('<div class="tab-link"></div>');
    $('.tab_main .tab_content:eq(0) .tab-link').html(str_nav);
    $(".tab_main .tab_content:eq(1)").append('<div class="tab_main" id="tab_main"><></div>');
    $('.tab_main .tab_content .tab_main').html('<div class="tab_content"><div class="tab-link"></div></div>'
      + '<div class="tab_content"><div class="tab-link"></div></div>'
      + '<div class="tab_content"><div class="tab-link"></div></div>'
      + '<div class="tab_content"><div class="tab-link"></div></div>');

    $(".tab_main .tab_content:eq(1) .tab_main .tab_content:eq(0) .tab-link").html(str_tab_0);
    $('.tab-link button').on("click", function (e) {
      $('button').attr("class", "btn btn-light btn-sm");
      $(this).addClass("btn-primary");
      $(this).removeClass("btn-light");
      etfList.etfListParams.subClass = $(this).val();
      etfList.etfListParams.etfApType = $(this).data('type');
      etfList.getEtfList(1);
    });
    /** tab切换 */
    $.each($(".js_navTabs:eq(0)"), function (k, v) {
      $(this).children().eq(0).addClass("active");
      $(v).on("click", "span", function () {
        var contentIndex = $(this).index();
        if (contentIndex == 1) {
          $(".tab_main .tab_content:eq(1) span").removeClass('active');
          $(".tab_main .tab_content:eq(1) span:eq(0)").addClass('active');
          $(".tab_main .tab_content:eq(1) .tab_main .tab_content:eq(0) .tab-link").html(str_tab_0);
          $(".tab_main .tab_content:eq(1) .tab_main .tab_content").hide();
          $(".tab_main .tab_content:eq(1) .tab_main .tab_content:eq(0)").show();
          etfList.etfListParams.subClass = '01';
          etfList.etfListParams.etfApType = '0';
          etfList.getEtfList(1);
        } else if (contentIndex == 0) {
          $(".tab_main:eq(0) > .tab_content:eq(0) > .tab-link").html(str_nav);
          etfList.etfListParams.subClass = '01,03,08,09,31';
          etfList.etfListParams.etfApType = '1';
          etfList.getEtfList(1);
        }
        $('.tab_main .tab_content:eq(1) .tab-link button').on("click", function (e) {
          var v = $(e.target);//获取当前点击事件的元素
          $('button').attr("class", "btn btn-light btn-sm");
          $(this).addClass("btn-primary");
          $(this).removeClass("btn-light");
          etfList.etfListParams.subClass = $(this).val();
          etfList.etfListParams.etfApType = $(this).data('type');
          etfList.getEtfList(1);
        });
      });
    });

    $.each($(".js_navTabs:eq(1)"), function (k, v) {
      $(this).children().eq(0).addClass("active");
      $(v).on("click", "span", function () {
        var contentIndex = $(this).index();
        if (contentIndex == 0) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(0) .tab-link").html(str_tab_0);
          etfList.etfListParams.subClass = '01';
          etfList.etfListParams.etfApType = '0';
          etfList.getEtfList(1);
        } else if (contentIndex == 1) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(1) .tab-link").html(str_tab_1);
          etfList.etfListParams.subClass = '02';
          etfList.etfListParams.etfApType = '0';
          etfList.getEtfList(1);
        } else if (contentIndex == 2) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(2) .tab-link").html(str_tab_2);
          etfList.etfListParams.subClass = '33';
          etfList.etfListParams.etfApType = '0';
          etfList.getEtfList(1);
        } else if (contentIndex == 3) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(3) .tab-link").html(str_tab_3);
          etfList.etfListParams.subClass = '06';
          etfList.etfListParams.etfApType = '0';
          etfList.getEtfList(1);
        }
        $('.tab_main .tab_content:eq(1) .tab_main .tab_content .tab-link button').on("click", function (e) {
          var v = $(e.target);//获取当前点击事件的元素
          $('button').attr("class", "btn btn-light btn-sm");
          $(this).addClass("btn-primary");
          $(this).removeClass("btn-light");
          etfList.etfListParams.subClass = $(this).val();
          etfList.etfListParams.etfApType = $(this).data('type');
          etfList.getEtfList(1);
        });
      });
    });
  },
  /**
   * 基金类型转义（不区分主动ETF、被动ETF）
   * subClass 基金子类型
   */
  typeConversion: function (subClass) {
    switch (subClass) {
      case '01':
        return '单市场股票（沪）ETF';
      case '02':
        return '单市场债券（沪）ETF';
      case '03':
        return '跨市场股票（沪深京）ETF';
      case '04':
        return '跨境ETF';
      case '05':
        return '交易型货币基金';
      case '06':
        return '黄金ETF';
      case '07':
        return '交易型货币基金';
      case '08':
        return '跨市场股票（沪深港京）ETF';
      case '09':
        return '单市场股票(科创板)ETF';
      case '31':
        return '跨市场股票(含科创板)ETF';
      case '32':
        return '跨市场债券（沪深）ETF';
      case '33':
        return '跨境ETF';
      case '34':
        return '多市场跨境ETF（日内回转）';
      case '35':
        return '多市场跨境ETF（非日内回转）';
      case '36':
        return '跨市场债券（银行间）ETF';
      case '37':
        return '现金申赎类债券ETF';
      case '38':
        return '商品期货ETF';
      case '11':
        return '普通LOF';
      case '12':
        return '财务分级LOF';
      case '13':
        return '多空分级LOF';
      case '14':
        return '封闭式LOF';
      case '15':
        return '科创板相关LOF';
      default:
        return '-';
    }
  },
  /**
   * 基金类型转义(区分主动ETF、被动ETF)
   * subClass 基金子类型
   * etfApType 主动ETF或被动ETF
   */
  typeZBConversion: function (subClass, etfApType) {
    if (etfApType === '0') {
      switch (subClass) {
        case '01':
          return '单市场股票（沪）ETF';
        case '02':
          return '单市场债券（沪）ETF';
        case '03':
          return '跨市场股票（沪深京）ETF';
        case '04':
          return '跨境ETF';
        case '05':
          return '交易型货币基金';
        case '06':
          return '黄金ETF';
        case '07':
          return '交易型货币基金';
        case '08':
          return '跨市场股票（沪深港京）ETF';
        case '09':
          return '单市场股票(科创板)ETF';
        case '31':
          return '跨市场股票(含科创板)ETF';
        case '32':
          return '跨市场债券（沪深）ETF';
        case '33':
          return '跨境ETF';
        case '34':
          return '多市场跨境ETF（日内回转）';
        case '35':
          return '多市场跨境ETF（非日内回转）';
        case '36':
          return '跨市场债券（银行间）ETF';
        case '37':
          return '现金申赎类债券ETF';
        case '38':
          return '商品期货ETF';
        case '11':
          return '普通LOF';
        case '12':
          return '财务分级LOF';
        case '13':
          return '多空分级LOF';
        case '14':
          return '封闭式LOF';
        case '15':
          return '科创板相关LOF';
        default:
          return '-';
      }
    } else if (etfApType === '1') {
      switch (subClass) {
        case '01':
          return '主动股票ETF';
        case '03':
          return '主动股票ETF';
        case '08':
          return '主动股票ETF';
        case '09':
          return '主动股票ETF';
        case '31':
          return '主动股票ETF';
        default:
          return '-';
      }
    }
    return '-';
  },
  /**
   * 是否为主动ETF
   * @params etfApType 主动ETF：1；被动ETF：0
   * @return 主动ETF：是；被动ETF：否
   */
  etfZBConversion: function (etfApType) {
    if (etfApType === '0') {
      return '否';
    } else if (etfApType === '1') {
      return '是';
    } 
    return '-';
  }
}

/**
 * @author JackCHEN
 * @version ${date} ${2022/04/21}
 * @method { dateNewReplace }
 * @param { String } date 时间
 * @param { String } type 回参类型对应 d == 日，m == 月 y == 年不传默认是日
 * @description 新增时间格式化工具，不会主动添加（）
 * @returns { Date } date
 */
function dateNewReplace(date, type) {
  switch (type) {
    case "d":
      return date && date != "-"
        ? date.substring(0, 4) +
        "-" +
        date.substring(4, 6) +
        "-" +
        date.substring(6)
        : date;
    case "m":
      return date && date != "-"
        ? date.substring(0, 4) + "-" + date.substring(4, 6)
        : date;
    case "y":
      return date && date != "-" ? date.substring(0, 4) : date;
    default:
      return date && date != "-"
        ? date.substring(0, 4) +
        "-" +
        date.substring(4, 6) +
        "-" +
        date.substring(6)
        : date;
  }
}
// 取两位小数,最后一位为0时不展示0
function stringFormatterTwo(d) {
  if (d == null || d == undefined || d == "null" || "" == d || "-" == d) {
    return "-";
  } else {
    if (d.indexOf(".") == -1) {
      return d;
    } else {
      if (d.substring(d.indexOf(".")).length > 1) {
        return parseFloat(parseFloat(d).toFixed(2));
      } else {
        return d;
      }
    }
  }
}
//返回参数处理
function retrunStr(str) {
  if (!str || str == "-") {
    return str;
  }
  return str;
}

var homeFundList = {
  //总览基金列表url
  fundListUrl: sseQueryURL + "commonSoaQuery.do",
  //总览基金列表参数
  fundListParams: {
    isPagination: true, //是否分页
    sqlId: "FUND_LIST",
    "pageHelp.pageSize": 5,
    "pageHelp.cacheSize": 1,
    fundType: "00",
    subClass: "01,02,03,04,06,08,09,31,32,33,34,35,36,37,38",
  },
  //总览etf规模url
  etfgmUrl: sseQueryURL + "commonQuery.do",
  //总览etf规模参数
  etfgmParams: {
    isPagination: true,
    sqlId: "COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L",
    "pageHelp.pageSize": 5,
    "pageHelp.cacheSize": 1,
    STAT_DATE: "",
  },
  //信息披露参数
  infoParams: {
    sqlId: "COMMON_PL_JJXX_JJGG_L",
    isPagination: true,
    SECURITY_CODE: "",
    ORG_BULLETIN_TYPE: "",
    OTHER_TYPE: "",
    START_DATE: "",
    END_DATE: "",
    "pageHelp.pageSize": 5,
    "pageHelp.pageCount": 50,
    "pageHelp.pageNo": 1,
    "pageHelp.beginPage": 1,
    "pageHelp.cacheSize": 1,
    "pageHelp.endPage": 5,
  },
  isfrist: true, // 每日默认首次访问
  // 成交概况总览参数
  cjgkListParam: {
    sqlId: "COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C",
    PRODUCT_CODE: "05",
    isPagination: true,
    "pageHelp.pageSize": 10,
    "pageHelp.pageNo": 1,
    "pageHelp.beginPage": 1,
    "pageHelp.cacheSize": 1,
    "pageHelp.endPage": 1,
  },
  init: function () {
    this.getFundList(); //基金列表
    this.getetfgmCode(); //etf规模
    this.getcjgkList(); //成交概况
    this.getInfoList(); //信息披露
  },
  //获取基金列表数据
  getFundList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="4">暂无数据</td></tr>';
    var fundListHtml = "<thead><tr>";
    fundListHtml += "<th>基金代码</th>";
    fundListHtml += "<th>基金扩位简称</th>";
    fundListHtml += "<th>基金管理公司</th>";
    fundListHtml += "</tr></thead><tbody>";
    getJSONP({
      url: _this.fundListUrl,
      data: _this.fundListParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          $.each(data.result, function (k, v) {
            fundListHtml += "<tr>";
            fundListHtml +=
              '<td class="text-nowrap"><a href="/assortment/fund/list/etfinfo/basic/index.shtml?FUNDID=' +
              v.fundCode +
              '" target="_blank">' +
              v.fundCode +
              "</a></td>"; //基金代码
            fundListHtml +=
              '<td class="text-nowrap">' + v.secNameFull + "</td>"; //基金扩位简称
            fundListHtml +=
              '<td class="text-nowrap"><a href="/assortment/fund/fundcompany/list/detail.shtml?COMPANYNAME=' +
              v.companyName +
              '" target="_blank">' +
              v.companyName +
              "</a></td>"; //基金管理公司
            fundListHtml += "</tr>";
          });
          fundListHtml += "</tbody>";
          $(".js_homeFundList .table").html(fundListHtml);
        } else {
          fundListHtml += emptyTr;
          fundListHtml += "</tbody>";
          $(".js_homeFundList .table").html(fundListHtml);
        }
      },
      errCallback: function () {
        fundListHtml += emptyTr;
        fundListHtml += "</tbody>";
        $(".js_homeFundList .table").html(fundListHtml);
      },
    });
  },
  getetfgmList: function (result) {
    var _this = this;
    var emptyTr = '<tr><td colspan="4">暂无数据</td></tr>';
    var etfgmHtml = "<thead><tr>";
    etfgmHtml += "<th>基金代码</th>";
    etfgmHtml += "<th>基金扩位简称</th>";
    etfgmHtml += '<th class="text-right">总份额(万份)</th>';
    etfgmHtml += "</tr></thead><tbody>";
    var codes = [];
    for (var i = 0; i < result.length; i++) {
      codes.push(result[i].SEC_CODE + "");
    }
    getJSONP({
      url: sseQueryURL + "security/stock/queryExpandName.do",
      data: {
        secCodes: codes.join(","),
      },
      successCallback: function (callBackDatas) {
        var codemap = new Map();
        if (callBackDatas.result) {
          for (var ind = 0; ind < callBackDatas.result.length; ind++) {
            var data = callBackDatas.result;
            codemap.set(data[ind][0], data[ind][1]);
          }
        }
        if (result && result.length != 0) {
          var len = result.length <= 5 ? result.length : 5;
          for (var i = 0; i < len; ++i) {
            var kwjc = codemap.get(result[i].SEC_CODE + "")
              ? codemap.get(result[i].SEC_CODE + "")
              : "-";
            var data = result[i];
            etfgmHtml += "<tr>";
            etfgmHtml +=
              '<td class="text-nowrap"><a target="_blank" href="/assortment/fund/list/etfinfo/basic/index.shtml?FUNDID=' +
              data.SEC_CODE +
              '">' +
              data.SEC_CODE +
              "</a></td>";
            etfgmHtml += '<td class="text-nowrap">' + kwjc + "</td>";
            etfgmHtml +=
              '<td class="text-nowrap"><div class="text-right">' +
              data.TOT_VOL +
              "</div></td>";
            etfgmHtml += "</tr>";
          }
          if (result[0].STAT_DATE) {
            $(".js_etfgm .new_date").html(result[0].STAT_DATE);
          }
          etfgmHtml += "</tbody>";
          $(".js_etfgm .table").html(etfgmHtml);
        } else {
          etfgmHtml += emptyTr;
          etfgmHtml += "</tbody>";
          $(".js_etfgm .table").html(etfgmHtml);
        }
      },
      errCallback: function () {
        etfgmHtml += emptyTr;
        etfgmHtml += "</tbody>";
        $(".js_etfgm .table").html(etfgmHtml);
      },
    });
  },
  //获取etf规模code
  getetfgmCode: function () {
    var _this = this;
    getJSONP({
      url: _this.etfgmUrl,
      data: _this.etfgmParams,
      successCallback: function (data) {
        _this.getetfgmList(data.result);
      },
    });
  },
  getcjgkList: function () {
    var _this = this;
    var emptyTr = '<tr><td colspan="3">暂无数据</td></tr>';
    var cjgkHtml = "<thead><tr>";
    cjgkHtml += "<th>单日情况</th>";
    cjgkHtml += '<th class="text-right">合计</th>';
    cjgkHtml += "</tr></thead><tbody>";
    getJSONP({
      type: "post",
      dataType: "jsonp",
      url: sseQueryURL + "commonQuery.do?jsonCallBack=?",
      data: _this.cjgkListParam,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          cjgkHtml +=
            '<tr><td>市价总值(亿元)</td><td class="text-right">' +
            stringFormatterTwo(data.result[0].TOTAL_VALUE) +
            "</td></tr>";
          cjgkHtml +=
            '<tr><td>流通市值(亿元)</td><td class="text-right">' +
            stringFormatterTwo(data.result[0].NEGO_VALUE) +
            "</td></tr>";
          cjgkHtml +=
            '<tr><td>成交量(亿股)</td><td class="text-right">' +
            stringFormatterTwo(data.result[0].TRADE_VOL) +
            "</td></tr>";
          cjgkHtml +=
            '<tr><td>成交金额(亿元)</td><td class="text-right">' +
            stringFormatterTwo(data.result[0].TRADE_AMT) +
            "</td></tr>";
          cjgkHtml += "</tbody>";
          $(".js_cjgk .table").html(cjgkHtml);
        } else {
          cjgkHtml += emptyTr;
          cjgkHtml += "</tbody>";
          $(".js_cjgk .table").html(cjgkHtml);
        }
      },
    });
  },
  //获取信息披露数据
  getInfoList: function () {
    var _this = this;
    var infoHtml = "";
    getJSONP({
      url: _this.etfgmUrl,
      data: _this.infoParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          $.each(data.result, function (k, v) {
            infoHtml +=
              '<li class="list-group-item"><a target="_blank" href="' +
              v.URL +
              '">' +
              v.TITLE +
              '</a><span class="new_date"
/* truncated: first 20KB of raw/sse_search_fund_2021.js */
