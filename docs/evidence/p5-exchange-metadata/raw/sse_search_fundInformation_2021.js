/**
 * ETF申购赎回清单
 * TAB分类
 */
var tab = {
  main: function () {
    let str_nav = '<button type="button" value="01,03,08,09,31" data-type="1" class="btn btn-primary btn-sm">主动股票ETF</button>';
    let str_tab_0 =
      '<button type="button" value="01" data-type="0" class="btn btn-primary btn-sm">单市场股票（沪）ETF</button>' +
      '<button type="button" value="03" data-type="0" class="btn btn-light btn-sm">跨市场股票（沪深京）ETF</button>' +
      '<button type="button" value="08" data-type="0" class="btn btn-lisght btn-sm">跨市场股票（沪港深京）ETF</button>' +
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
      etfList.etfListParams.ETF_CLASS = $(this).val();
      etfList.etfListParams.ETF_AP_TYPE = $(this).data('type');
      etfList.getETFList(1);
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
          etfList.etfListParams.ETF_CLASS = '01';
          etfList.etfListParams.ETF_AP_TYPE = '0';
          etfList.getETFList(1);
        } else if (contentIndex == 0) {
          $(".tab_main:eq(0) > .tab_content:eq(0) > .tab-link").html(str_nav);
          etfList.etfListParams.ETF_CLASS = '01,03,08,09,31';
          etfList.etfListParams.ETF_AP_TYPE = '1';
          etfList.getETFList(1);
        }
        $('.tab_main .tab_content:eq(1) .tab-link button').on("click", function (e) {
          var v = $(e.target);//获取当前点击事件的元素
          $('button').attr("class", "btn btn-light btn-sm");
          $(this).addClass("btn-primary");
          $(this).removeClass("btn-light");
          etfList.etfListParams.ETF_CLASS = $(this).val();
          etfList.etfListParams.ETF_AP_TYPE = $(this).data('type');
          etfList.getETFList(1);
        });
      });
    });

    $.each($(".js_navTabs:eq(1)"), function (k, v) {
      $(this).children().eq(0).addClass("active");
      $(v).on("click", "span", function () {
        var contentIndex = $(this).index();
        if (contentIndex == 0) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(0) .tab-link").html(str_tab_0);
          etfList.etfListParams.ETF_CLASS = '01';
          etfList.etfListParams.ETF_AP_TYPE = '0';
          etfList.getETFList(1);
        } else if (contentIndex == 1) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(1) .tab-link").html(str_tab_1);
          etfList.etfListParams.ETF_CLASS = '02';
          etfList.etfListParams.ETF_AP_TYPE = '0';
          etfList.getETFList(1);
        } else if (contentIndex == 2) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(2) .tab-link").html(str_tab_2);
          etfList.etfListParams.ETF_CLASS = '33';
          etfList.etfListParams.ETF_AP_TYPE = '0';
          etfList.getETFList(1);
        } else if (contentIndex == 3) {
          $(".tab_main .tab_content .tab_main .tab_content:eq(3) .tab-link").html(str_tab_3);
          etfList.etfListParams.ETF_CLASS = '06';
          etfList.etfListParams.ETF_AP_TYPE = '0';
          etfList.getETFList(1);
        }
        $('.tab_main .tab_content:eq(1) .tab_main .tab_content .tab-link button').on("click", function (e) {
          var v = $(e.target);//获取当前点击事件的元素
          $('button').attr("class", "btn btn-light btn-sm");
          $(this).addClass("btn-primary");
          $(this).removeClass("btn-light");
          etfList.etfListParams.ETF_CLASS = $(this).val();
          etfList.etfListParams.ETF_AP_TYPE = $(this).data('type');
          etfList.getETFList(1);
        });
      });
    });
  },
}


/**
 * 最新基金公告
 */
var fundAnnouncement = {
  nowDate: get_systemDate_global(),
  fundAnnouncementUrl: sseQueryURL + 'commonQuery.do',
  fundAnnouncementParams: {
    'isPagination': true,
    'pageHelp.pageSize': 25,
    'pageHelp.pageNo': 1,
    'pageHelp.beginPage': 1,
    'pageHelp.cacheSize': 1,
    'pageHelp.endPage': 1,
    'type': 'inParams',
    'sqlId': 'COMMON_PL_JJXX_JJGG_NEW_L',
    'TITLE': '', //关键字
    'SECURITY_CODE': '', //证券代码
    'BULLETIN_TYPE': '',
    'START_DATE': '',
    'END_DATE': '',
    'DATE_DESC': 1,
    'DATE_ASC': '',
    'CODE_DESC': '',
    'CODE_ASC': '',
  },
  //公告类型数据
  announcementTypeOption: [{
    value: 'fund01,fund02,fund03,fund04,fund05,fund06',
    name: '全部'
  },
  {
    value: 'fund01',
    name: '募集'
  },
  {
    value: 'fund02',
    name: '上市'
  },
  {
    value: 'fund03',
    name: '定期报告'
  },
  {
    value: 'fund04',
    name: '临时报告'
  },
  {
    value: 'fund05',
    name: '基金运作'
  },
  {
    value: 'fund06',
    name: '基金管理人公告'
  },
  ],
  init: function () {
    this.loadEvents();
    this.getStaticList();
  },
  loadEvents: function () {
    var _this = this;
    $(".js_keywords input").attr("placeholder", "关键字");
    //日期范围渲染
    laydate({
      elem: ".js_dateRange input",
      theme: '#b50005',
      format: 'yyyy-MM-dd',
      range: true,
      value: dateMaxLimit(1),
      isInitValue: false,
      min: '1990-12-19',
      trigger: 'click',
      btns: ['confirm'],
      extrabtns: [
        {
          id: "today",
          text: "今日",
          range: latestType('today')
        },
        {
          id: "tomorrow",
          text: "明日",
          range: latestType('tomorrow')
        },
        {
          id: "latestThree",
          text: "近三日",
          range: latestType('threeDay')
        },
        {
          id: "latestWeek",
          text: "近一周",
          range: latestType('week')
        },
        {
          id: "latestMonth",
          text: "近一月",
          range: latestType('monthOne')
        },
        {
          id: "latestThreeMonth",
          text: "近三月",
          range: latestType('monthThree')
        },
      ],
      done: function (value, date, endDate) {
        //选择时间触发查询
        setTimeout(function () {
          _this.setFundAnnouncementParams();
        }, 500);
      },
    });
    //下拉框数据渲染
    bootstrapSelect({
      method: function () {
        //公告类型数据渲染
        $(".js_announcementType .selectpicker").html(addSelectOption(_this.announcementTypeOption)).selectpicker('refresh').selectpicker('render');
        //下拉框改变触发查询
        $(".js_announcementType .selectpicker").on('changed.bs.select', function (e) {
          _this.setFundAnnouncementParams();
        });
      }
    });
    //点击搜索、回车触发查询
    triggerSearch(_this.setFundAnnouncementParams);
  },
  //获取静态数据
  getStaticList: function () {
    var _this = this;
    if ($('#jsonDom').length == 0) {
      $('.js_fundAnnouncement').append('<ul class="list-group list-group-flush" id="jsonDom"></ul>');
    }
    $.getJSON('/disclosure/fund/announcement/json/fund_bulletin_publish_order.json?v=' + Math.random(), function (dataJson) {
      if (dataJson.publishData && dataJson.publishData.length > 0) {
        var fundAnnouncementHtml = '';
        $.each(dataJson.publishData, function (k, v) {
          fundAnnouncementHtml += '<li class="list-group-item">';
          fundAnnouncementHtml += '<div class="codeTitle">';
          fundAnnouncementHtml += '<span class="companyCode">' + ((v.securityCode && v.securityCode != '') ? ('[' + v.securityCode + ']') : '') + '</span>';
          fundAnnouncementHtml += '<a href="' + v.bulletinUrl + '" target="_blank"><span onclick="clickFundPdf($(this))">' + v.bulletinTitle + '</span></a>';
          fundAnnouncementHtml += '</div>';
          fundAnnouncementHtml += '<span class="new_date">' + (v.discloseDate ? v.discloseDate : '-') + '</span>';
          fundAnnouncementHtml += '</li>';
        })
        $(".js_fundAnnouncement .list-group").html(fundAnnouncementHtml);
      } else {
        $(".js_fundAnnouncement .list-group").html('<li class="list-group-item">暂无数据</li>');
      }
    })
  },
  setFundAnnouncementParams: function () {
    var _this = fundAnnouncement;
    var inputCode = $("#inputCode").val(); //证券代码
    var beginDate = $(".js_dateRange input").val().substr(0, 10); //开始日期
    var endDate = $(".js_dateRange input").val().substr(-10); //结束日期
    var keywords = $(".js_keywords input").val(); //关键字
    var announceType = $(".js_announcementType .selectpicker").val(); //公告类型
    var param1 = '',
      param2 = '';
    if (announceType.substring(0, 6) == 'other-') {
      param1 = announceType.replace('other-', '');
    } else {
      param2 = announceType;
    }
    if (new Date(beginDate) > new Date(endDate)) {
      bootstrapModal({ text: "开始日期不能大于结束日期" });
      return;
    }
    //无代码，无关键字，无日期
    if (inputCode == '' && beginDate == '' && keywords == '') {
      bootstrapModal({ text: "请您指定证券代码或日期后再进行查询" });
      //代码、关键词为不空，时间为空
    } else if ((inputCode != '' || keywords != '') && beginDate == '') {
      if (isNaN(inputCode) && inputCode != '') {
        bootstrapModal({ text: "证券代码必须为6位数字，请根据智能提示选择证券代码后查询" });
      } else if (inputCode.length != 6 && inputCode != "") {
        bootstrapModal({ text: "证券代码必须为6位数字" });
      } else {
        //取第二天日期
        endDate = changeFormatDate(_this.nowDate, 1, 0, 0);
        //向前推三年
        beginDate = changeFormatDate(endDate, 0, 0, -3);
        //日期框赋值
        $(".js_dateRange input").val(beginDate + ' - ' + endDate);
        //修改参数
        _this.changeParams(inputCode, keywords, param2, param1, beginDate, endDate);
        //调用接口
        _this.getfundAnnouncementList(1);
      }
    } else if (inputCode == '' && keywords == '' && beginDate != '') {
      if (!IsDayLimit(beginDate, endDate, 0, 3, 0)) {
        bootstrapModal({ text: "您未指定证券代码，查询将只提供日期间隔不超过3个月的公告" });
        //向前推三个月
        beginDate = changeFormatDate(endDate, 0, -3, 0);
        //取当前系统时间
        //时间控件赋值
        $(".js_dateRange input").val(beginDate + ' - ' + endDate);
        _this.changeParams(inputCode, keywords, param2, param1, beginDate, endDate);
        //调用接口
        _this.getfundAnnouncementList(1);
      } else {
        //修改参数
        _this.changeParams(inputCode, keywords, param2, param1, beginDate, endDate);
        //调用接口
        _this.getfundAnnouncementList(1);
      }
      //代码或关键词不为空，时间不为空
    } else if (inputCode != '' || keywords != "" && beginDate != "") {
      if (!IsDayLimit(beginDate, endDate, 0, 0, 3)) {
        bootstrapModal({ text: "查询只提供日期间隔不超过3年的公告" });
      } else if (isNaN(inputCode) && inputCode != '') {
        bootstrapModal({ text: "证券代码必须为6位数字，请根据智能提示选择证券代码后查询" });
      } else if (inputCode.length != 6 && inputCode != "") {
        bootstrapModal({ text: "证券代码必须为6位数字" });
      } else {
        //修改参数
        _this.changeParams(inputCode, keywords, param2, param1, beginDate, endDate);
        //调用接口
        _this.getfundAnnouncementList(1);
      }
    }
  },
  changeParams: function (inputCode, keywords, param2, param1, beginDate, endDate) {
    var _this = this;
    _this.fundAnnouncementParams.SECURITY_CODE = inputCode; //证券代码
    _this.fundAnnouncementParams.TITLE = keywords; //关键字
    _this.fundAnnouncementParams.BULLETIN_TYPE = param2;
    _this.fundAnnouncementParams.OTHER_TYPE = param1;
    _this.fundAnnouncementParams.START_DATE = beginDate;
    _this.fundAnnouncementParams.END_DATE = endDate;
  },
  //排序icon的点击事件
  sortButton: function (val) {
    if (val == 1) {
      fundAnnouncement.fundAnnouncementParams.DATE_DESC = '';
      fundAnnouncement.fundAnnouncementParams.DATE_ASC = '';
      if (fundAnnouncement.fundAnnouncementParams.CODE_DESC == 1) {
        fundAnnouncement.fundAnnouncementParams.CODE_ASC = 1;
        fundAnnouncement.fundAnnouncementParams.CODE_DESC = '';
      } else {
        fundAnnouncement.fundAnnouncementParams.CODE_DESC = 1;
        fundAnnouncement.fundAnnouncementParams.CODE_ASC = '';
      }
    } else if (val == 2) {
      fundAnnouncement.fundAnnouncementParams.CODE_DESC = '';
      fundAnnouncement.fundAnnouncementParams.CODE_ASC = '';
      if (fundAnnouncement.fundAnnouncementParams.DATE_DESC == 1) {
        fundAnnouncement.fundAnnouncementParams.DATE_ASC = 1;
        fundAnnouncement.fundAnnouncementParams.DATE_DESC = '';
      } else {
        fundAnnouncement.fundAnnouncementParams.DATE_DESC = 1;
        fundAnnouncement.fundAnnouncementParams.DATE_ASC = '';
      }
    }
    fundAnnouncement.getfundAnnouncementList(1);
  },
  getfundAnnouncementList: function (pageIndex) {
    if ($('#jsonDom').length > 0) {
      $('#jsonDom').remove();
    }
    var _this = this;
    if (!paginationChange(_this.fundAnnouncementParams, pageIndex)) { //触发分页改变分页参数
      return;
    }

    //gio基金公告筛选埋点
    var _sseAnnouncementType_var = "";
    if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund01,fund02,fund03,fund04,fund05,fund06") {
      _sseAnnouncementType_var = "全部";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund01") {
      _sseAnnouncementType_var = "募集";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund02") {
      _sseAnnouncementType_var = "上市";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund03") {
      _sseAnnouncementType_var = "定期报告";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund04") {
      _sseAnnouncementType_var = "临时报告";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund05") {
      _sseAnnouncementType_var = "基金运作";
    } else if (_this.fundAnnouncementParams.BULLETIN_TYPE == "fund06") {
      _sseAnnouncementType_var = "基金管理人公告";
    }
    gdp("track", "sseFundAnnouncementClick", {
      sseSecurityCode_var: _this.fundAnnouncementParams.SECURITY_CODE,
      sseKey_var: _this.fundAnnouncementParams.TITLE,
      sseAnnouncementType_var: _sseAnnouncementType_var,
      sseStartDate_var: _this.fundAnnouncementParams.START_DATE,
      sseEndDate_var: _this.fundAnnouncementParams.END_DATE,
    });

    var empryTr = '<tr><td colspan="5">暂无数据</td></tr>';
    var fundAnnouncementHtml = '<thead><tr>';
    fundAnnouncementHtml += '<th style="min-width: 80px;" onclick="fundAnnouncement.sortButton(1)">基金代码<span class="sort-span"><em class="caret-em caret-em-down' + (fundAnnouncement.fundAnnouncementParams.CODE_ASC == 1 ? ' caret-on' : '') + '"></em><em class="caret-em caret-em-up' + (fundAnnouncement.fundAnnouncementParams.CODE_DESC == 1 ? ' caret-on' : '') + '"></em></span></th>';
    fundAnnouncementHtml += '<th>基金扩位简称</th>';
    fundAnnouncementHtml += '<th>公告标题</th>';
    fundAnnouncementHtml += '<th></th>';
    fundAnnouncementHtml += '<th style="min-width: 80px;" onclick="fundAnnouncement.sortButton(2)">公告时间<span class="sort-span"><em class="caret-em caret-em-down' + (fundAnnouncement.fundAnnouncementParams.DATE_ASC == 1 ? ' caret-on' : '') + '"></em><em class="caret-em caret-em-up' + (fundAnnouncement.fundAnnouncementParams.DATE_DESC == 1 ? ' caret-on' : '') + '"></em></span></th>';
    fundAnnouncementHtml += '</tr></thead><tbody>';
    getJSONP({
      type: 'post',
      dataType: 'jsonp',
      url: _this.fundAnnouncementUrl,
      data: _this.fundAnnouncementParams,
      successCallback: function (data) {
        if (data && data.result && data.result.length > 0) {
          $.each(data.result, function (k, v) {
            fundAnnouncementHtml += '<tr>';
            fundAnnouncementHtml += '<td class="text-nowrap">' +
              (v.SECURITY_CODE ? v.SECURITY_CODE : "") +
              "</a></td>"; //公募REITs代码
            fundAnnouncementHtml +=
              '<td class="text-nowrap">' +
              (isNull(v.FUND_EXPANSION_ABBR) ? v.FUND_EXPANSION_ABBR : "-") +
              "</a></td>"; //扩位简称	
            fundAnnouncementHtml += '<td><a class="table_titlewrap" href="' + v.URL + '" target="_blank"><span onclick="clickFundPdf($(this))">' + v.TITLE + '</span></a></td>'; //公告标题
            fundAnnouncementHtml +=
              '<td class="text-center"><a class="iconfont iconxiazai" style="cursor: pointer;color: #bc0007 !important" href="' +
              (v.URL ? v.URL : "") +
              '" title="点击下载公告文件" download="' + (v.TITLE ? v.TITLE + obtainFileType(v.URL) : "文件" + obtainFileType(v.URL)) + '"></a></td>'; //下载
            fundAnnouncementHtml += '<td class="text-nowrap">' + v.SSEDATE + '</td>'; //公告时间
          })
          fundAnnouncementHtml += '</tbody>';
          $(".js_fundA
/* truncated: first 20KB of raw/sse_search_fundInformation_2021.js */
