/**
 * 基金成交概况-每日概况
 */

// 时间格式化
function dateReplace(date) {
    return date ?
        date.substring(0, 4) +
        "-" +
        date.substring(4, 6) +
        "-" +
        date.substring(6) :
        "-";
}

var overviewDay = {
    overviewDayUrl: sseQueryURL + "commonQuery.do?jsonCallBack=?",
    overviewDayParams: {
        // 'sqlId': 'COMMON_SSE_SJ_GPSJ_CJGK_DAYCJGK_C',
        sqlId: "COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C",
        // 'searchDate': '',
        SEARCH_DATE: "",
        PRODUCT_CODE: "05,13,16,14,15,12",
        type: "inParams",
    },
    init: function () {
        this.loadEvents();
    },
    loadEvents: function () {
        var _this = this;
        //日期范围渲染
        laydate({
            elem: ".js_date input",
            theme: "#b50005",
            format: "yyyy-MM-dd",
            trigger: "click",
            btns: ["confirm"],
            done: function (value, date, endDate) {
                //选择时间触发查询
                setTimeout(function () {
                    _this.setOverviewDayParams();
                }, 500);
            },
        });
        //点击搜索、回车触发查询
        triggerSearch(_this.setOverviewDayParams);
        //初始加载
        _this.getOverviewDayList();
    },
    setOverviewDayParams: function () {
        var _this = overviewDay;
        var searchDate = $(".js_date input").val() ? $(".js_date input").val() : "";
        $(".js_overviewDay .title_lev2 .new_date").html("数据日期：" + searchDate);
        _this.overviewDayParams.SEARCH_DATE = searchDate;
        _this.getOverviewDayList();
    },
    getOverviewDayList: function () {
        var _this = this;
        var deal_time_2 = new Date('2022-09-05').getTime();
        var emptyTr = '<tr><td colspan="18">暂无数据</td></tr>';
        var overviewDayHtml = "<thead><tr>";
        overviewDayHtml += "<th>单日情况</th>";
        overviewDayHtml += '<th class="text-right">基金</th>';
        // overviewDayHtml += '<th class="text-right">封闭式基金</th>';
        overviewDayHtml += '<th class="text-right">ETF</th>';
        overviewDayHtml += '<th class="text-right">公募REITs</th>';
        overviewDayHtml += '<th class="text-right">LOF</th>';
        overviewDayHtml += '<th id="dealFund" class="text-right" style="display:none">交易型货币基金</th>';
        overviewDayHtml += '<th class="text-right">基金回购</th>';
        overviewDayHtml += "</tr></thead><tbody>";
        getJSONP({
            type: "post",
            dataType: "jsonp",
            url: _this.overviewDayUrl,
            data: _this.overviewDayParams,
            successCallback: function (data) {
                if (data && data.result && data.result.length > 0) {
                    //初次加载 更新数据日期及插件日期
                    if (!$(".js_date input").val()) {
                        $(".js_overviewDay .title_lev2 .new_date").html(
                            "数据日期：" + dateReplace(data.result[0].TRADE_DATE)
                        );
                        $(".js_date input").val(dateReplace(data.result[0].TRADE_DATE));
                    }
                    var deal_time_1 = new Date(dateReplace(data.result[0].TRADE_DATE)).getTime();
                    var dealFundState = false;
                    if(deal_time_1 < deal_time_2){
                        dealFundState = true;
                    } else {
                        dealFundState = false;
                    }
                    var resultDatas = [];
                    $.each(data.result, function (k, v) {
                        var resultData = [];
                        //数组传入顺序固定，与表格第一列抱持一致，类型作为行数据获取标准（通过类型下标获取行数据）
                        // resultData.push(v.PRODUCT_TYPE);//基金类型
                        // resultData.push(v.TX_NUM);//挂牌数
                        // resultData.push(v.TX_VOLUME_FULL);//成交量
                        // resultData.push(v.TX_AMOUNT_FULL);//成交金额
                        // resultData.push(v.TRADING_TX_FULL);//成交笔数
                        // resultData.push(v.CAL_DATE);//日期
                        // resultDatas.push(resultData);
                        resultData.push(v.PRODUCT_CODE); //基金类型
                        resultData.push(isZero(v.LIST_NUM)); //挂牌数
                        resultData.push(isZero(v.TRADE_VOL)); //成交量
                        resultData.push(isZero(v.TRADE_AMT)); //成交金额
                        // resultData.push(v.TRADE_VOL);//成交笔数
                        // resultData.push(v.TRADE_DATE);//日期
                        resultDatas.push(resultData);
                    });
                    //横向变纵向
                    resultDatas = changearr(resultDatas);
                    //获取下标
                    var FUNDINDEX = resultDatas[0].indexOf("05"); //基金下标
                    // var CLOSEFUNDINDEX = resultDatas[0].indexOf('3');//证券投资基金（封闭式基金）下标
                    var ETFINDEX = resultDatas[0].indexOf("13"); //ETF下标
                    var LOFINDEX = resultDatas[0].indexOf("14"); //LOF下标
                    var MMFINDEX = resultDatas[0].indexOf("15"); //交易型货币基金下标
                    var REITSINDEX = resultDatas[0].indexOf("16"); //公募REITS
                    var BUYBACKFUNDINDEX = resultDatas[0].indexOf("12"); //基金回购下标
                    $.each(resultDatas, function (k, v) {
                        if (k > 0 && k < 5) {
                            overviewDayHtml += "<tr>";
                            if (k == 1) {
                                overviewDayHtml += '<td class="text-nowrap">挂牌数</td>'; //单日情况
                            } else if (k == 2) {
                                overviewDayHtml += '<td class="text-nowrap">成交量(亿份)</td>'; //单日情况
                            } else if (k == 3) {
                                overviewDayHtml +=
                                    '<td class="text-nowrap">成交金额(亿元)</td>'; //单日情况
                            }
                            // else if (k == 4) {
                            //   overviewDayHtml += '<td class="text-nowrap">成交笔数(亿股)</td>';    //单日情况
                            // }
                            overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (FUNDINDEX != -1 ? v[FUNDINDEX] : "-") +
                                "</td>"; //基金
                            // overviewDayHtml += '<td class="text-right text-nowrap">' +
                            // ((CLOSEFUNDINDEX != -1) ? v[CLOSEFUNDINDEX] : '-')
                            //  + '</td>';//封闭式基金
                            overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (ETFINDEX != -1 ? v[ETFINDEX] : "-") +
                                "</td>"; //ETF
                            overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (REITSINDEX != -1 ? v[REITSINDEX] : "-") +
                                "</td>"; //公募REITs
                            overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (LOFINDEX != -1 ? v[LOFINDEX] : "-") +
                                "</td>"; //LOF
                            if(dealFundState){
                                overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (MMFINDEX != -1 ? v[MMFINDEX] : "-") +
                                "</td>"; //交易型货币基金
                            }
                            overviewDayHtml +=
                                '<td class="text-right text-nowrap">' +
                                (BUYBACKFUNDINDEX != -1 ? v[BUYBACKFUNDINDEX] : "-") +
                                "</td>"; //基金回购
                            overviewDayHtml += "</tr>";
                        }
                    });
                    overviewDayHtml += "</tbody>";
                    $(".js_overviewDay .table").html(overviewDayHtml);
                    if(dealFundState){
                        $('#dealFund').show();
                    } else {
                        $('#dealFund').hide();
                    }
                } else {
                    overviewDayHtml += emptyTr;
                    overviewDayHtml += "</tbody>";
                    $(".js_overviewDay .table").html(overviewDayHtml);
                    if($(".js_date input").val()){
                        var deal_time_1 = new Date($(".js_date input").val()).getTime();
                        if(deal_time_1 < deal_time_2){
                            $('#dealFund').show();
                        } else {
                            $('#dealFund').hide();
                        }
                    } else {
                        $('#dealFund').show();
                    }
                }
            },
            errCallback: function () {
                overviewDayHtml += emptyTr;
                overviewDayHtml += "</tbody>";
                $(".js_overviewDay .table").html(overviewDayHtml);
                if($(".js_date input").val()){
                    var deal_time_1 = new Date($(".js_date input").val()).getTime();
                    if(deal_time_1 < deal_time_2){
                        $('#dealFund').show();
                    } else {
                        $('#dealFund').hide();
                    }
                } else {
                    $('#dealFund').show();
                }
            },
        });
    },
};
if ($(".js_overviewDay").length > 0) {
    overviewDay.init();
}
//基金成交概况-每日概况 END

/**
 * 基金成交概况-每周基金情况
 */
var overviewWeekly = {
    todayDate: get_systemDate_global(),
    overviewWeeklyUrl: sseQueryURL + "commonQuery.do?jsonCallBack=?",
    isfrist: true, // 默认首次访问
    overviewWeeklyParams: {
        // 'sqlId': 'COMMON_SSE_SJ_GPSJ_CJGK_WEEKCJGK_C',
        sqlId: "COMMON_SSE_SJ_GPSJ_CJGK_MZGK_C",
        PRODUCT_CODE: "",
        // 'startDate': '',
        // 'endDate': '',
        PRODUCT_CODE: "05,13,16,14,15,12",
        START_DATE: "",
        END_DATE: "",
        type: "inParams",
    },
    init: function () {
        this.loadEvents();
    },
    loadEvents: function () {
        var _this = this;
        //日期范围渲染
        laydate({
            elem: ".js_date input",
            theme: "#b50005",
            format: "yyyy-MM-dd",
            trigger: "click",
            btns: ["confirm"],
            done: function (value, date, endDate) {
                //选择时间触发查询
                setTimeout(function () {
                    _this.setOverviewWeeklyParams();
                }, 500);
            },
        });
        //点击搜索、回车触发查询
        triggerSearch(_this.setOverviewWeeklyParams);
        //初始加载
        var dayNum = new Date(_this.todayDate).getDay();
        var day = getXDayString(_this.todayDate, 5); //获取本周五
        if (!(dayNum == 6 || dayNum == 0)) {
            var friday = new Date(day);
            friday.setDate(friday.getDate() - 7);
            day = turnDateToString(friday); //获取上周五
        }
        var monday = getXDayString(day, 1);
        var sunday = getXDayString(day, 7);
        $(".js_date input").val(day);
        $(".js_overviewWeekly .title_lev2 .new_date").html(
            "数据日期：" + monday + "至" + sunday
        );
        _this.overviewWeeklyParams.START_DATE = monday;
        _this.overviewWeeklyParams.END_DATE = sunday;
        _this.getOverviewWeeklyList();
    },
    setOverviewWeeklyParams: function () {
        var _this = overviewWeekly;
        var searchDate = $(".js_date input").val() ? $(".js_date input").val() : "";
        var monday = getXDayString(searchDate, 1);
        var sunday = getXDayString(searchDate, 7);
        $(".js_overviewWeekly .title_lev2 .new_date").html(
            "数据日期：" + monday + "至" + sunday
        );
        _this.overviewWeeklyParams.START_DATE = monday;
        _this.overviewWeeklyParams.END_DATE = sunday;
        _this.getOverviewWeeklyList();
    },
    getOverviewWeeklyList: function () {
        var _this = this;
        var deal_time_2 = new Date('2022-08-29').getTime();
        if (_this.isfrist) {
            _this.overviewWeeklyParams.START_DATE = "";
            _this.overviewWeeklyParams.END_DATE = "";
        }
        var emptyTr = '<tr><td colspan="18">暂无数据</td></tr>';
        var overviewWeeklyHtml = "<thead><tr>";
        overviewWeeklyHtml += "<th>本周情况</th>";
        overviewWeeklyHtml += '<th class="text-right">基金</th>';
        // overviewWeeklyHtml += '<th class="text-right">封闭式基金</th>';
        overviewWeeklyHtml += '<th class="text-right">ETF</th>';
        overviewWeeklyHtml += '<th class="text-right">公募REITs</th>';
        overviewWeeklyHtml += '<th class="text-right">LOF</th>';
        overviewWeeklyHtml += '<th id="dealFund" class="text-right" style="display:none">交易型货币基金</th>';
        overviewWeeklyHtml += '<th class="text-right">基金回购</th>';
        overviewWeeklyHtml += "</tr></thead><tbody>";
        getJSONP({
            type: "post",
            dataType: "jsonp",
            url: _this.overviewWeeklyUrl,
            data: _this.overviewWeeklyParams,
            successCallback: function (data) {
                if (data && data.result && data.result.length > 0) {
                    var deal_time_1 = new Date(dateReplace(data.result[0].END_DATE)).getTime();
                    var dealFundState = false;
                    if(deal_time_1 < deal_time_2){
                        dealFundState = true;
                    } else {
                        dealFundState = false;
                    }
                    var resultDatas = [];
                    $.each(data.result, function (k, v) {
                        var resultData = [];
                        //数组传入顺序固定，与表格第一列抱持一致，类型作为行数据获取标准（通过类型下标获取行数据）
                        resultData.push(
                            v.PRODUCT_CODE == "-" || v.PRODUCT_CODE == undefined ?
                            v.PRODUCT_CODE_B :
                            v.PRODUCT_CODE
                        ); //基金类型
                        resultData.push(isZero(v.LIST_NUM)); //挂牌数
                        resultData.push(isZero(v.TRADE_AMT)); //成交金额(亿元)
                        resultData.push(
                            isZero(v.HIGH_AMT) +
                            "<br>" +
                            "(" +
                            dateReplace(v.HIGH_AMT_DATE) +
                            ")"
                        ); //最高成交金额(亿元)+最高成交金额对应日期
                        resultData.push(
                            isZero(v.LOW_AMT) +
                            "<br>" +
                            "(" +
                            dateReplace(v.LOW_AMT_DATE) +
                            ")"
                        ); //最低成交金额(亿元)+最低成交金额对应日期
                        resultData.push(isZero(v.TRADE_VOL)); //成交量(亿份)
                        resultData.push(
                            isZero(v.HIGH_VOL) +
                            "<br>" +
                            "(" +
                            dateReplace(v.HIGH_VOL_DATE) +
                            ")"
                        ); //最高成交量(亿份)+最高成交量对应日期
                        resultData.push(
                            isZero(v.LOW_VOL) +
                            "<br>" +
                            "(" +
                            dateReplace(v.LOW_VOL_DATE) +
                            ")"
                        ); //最低成交量(亿份)+最低成交量对应日期
                        // resultData.push(v.TRADING_TX);//成交笔数(万笔)
                        // resultData.push(v.HGH_TRN + '<br>' + '(' + v.HGH_TRND + ')');//最高成交笔数(万笔)+最高成交笔数对应日期
                        // resultData.push(v.LOW_TRN + '<br>' + '(' + v.LOW_TRND + ')');//最低成交笔数(万笔)+最低成交笔数对应日期
                        resultData.push(v.WEEK_TRADE_DAYS); //累计交易天数(天)

                        resultDatas.push(resultData);
                    });
                    //横向变纵向
                    resultDatas = changearr(resultDatas);
                    //获取下标
                    var FUNDINDEX = resultDatas[0].indexOf("05"); //基金下标
                    //   var CLOSEFUNDINDEX = resultDatas[0].indexOf('3');//证券投资基金（封闭式基金）下标
                    var ETFINDEX = resultDatas[0].indexOf("13"); //ETF下标
                    var LOFINDEX = resultDatas[0].indexOf("14"); //LOF下标
                    var MMFINDEX = resultDatas[0].indexOf("15"); //交易型货币基金下标
                    var REITSINDEX = resultDatas[0].indexOf("16"); //公募REITs
                    var BUYBACKFUNDINDEX = resultDatas[0].indexOf("12"); //基金回购下标

                    $.each(resultDatas, function (k, v) {
                        if (k > 0 && k < 12) {
                            overviewWeeklyHtml += "<tr>";
                            if (k == 1) {
                                overviewWeeklyHtml += "<td>挂牌数</td>"; //本周情况
                            } else if (k == 2) {
                                overviewWeeklyHtml += "<td>成交金额(亿元)</td>"; //本周情况
                            } else if (k == 3) {
                                overviewWeeklyHtml += "<td>最高成交金额(亿元)</td>"; //本周情况
                            } else if (k == 4) {
                                overviewWeeklyHtml +=
                                    '<td class="text-nowrap">最低成交金额(亿元)</td>'; //本周情况
                            } else if (k == 5) {
                                overviewWeeklyHtml += "<td>成交量(亿份)</td>"; //本周情况
                            } else if (k == 6) {
                                overviewWeeklyHtml += "<td>最高成交量(亿份)</td>"; //本周情况
                            } else if (k == 7) {
                                overviewWeeklyHtml += "<td>最低成交量(亿份)</td>"; //本周情况
                            }
                            //   else if (k == 8) {
                            //     // overviewWeeklyHtml += '<td>成交笔数(万笔)</td>';    //本周情况
                            //   }
                            //   else if (k == 9) {
                            //     overviewWeeklyHtml += '<td>最高成交笔数(万笔)</td>'; //本周情况
                            //   } else if (k == 10) {
                            //     overviewWeeklyHtml += '<td>最低成交
/* truncated: first 20KB of raw/sse_search_fundData_2021.js */
