import {dismissTagList, genTagList} from "../../util/noRelyPCFunction";
import {getRandom, isMobile} from "../../util/functions";
import {hideElements} from "../ui/hideElements";
import {uploadFiles} from "../upload";
import {fetchSyncPost} from "../../util/fetch";
import {hideMessage, showMessage} from "../../dialog/message";
import {openEmojiPanel, unicode2Emoji} from "../../emoji";
import {upDownHint} from "../../util/upDownHint";
import {openGlobalSearch} from "../../search/util";
import {Dialog} from "../../dialog";
import {Constants} from "../../constants";
import {assetMenu} from "../../menus/protyle";
import {previewImages} from "../preview/image";
import {Menu} from "../../plugin/Menu";
import {escapeAttr, escapeHtml} from "../../util/escape";

const bgs = [
    "background:radial-gradient(black 3px, transparent 4px),radial-gradient(black 3px, transparent 4px),linear-gradient(#fff 4px, transparent 0),linear-gradient(45deg, transparent 74px, transparent 75px, #a4a4a4 75px, #a4a4a4 76px, transparent 77px, transparent 109px),linear-gradient(-45deg, transparent 75px, transparent 76px, #a4a4a4 76px, #a4a4a4 77px, transparent 78px, transparent 109px),#fff;background-size: 109px 109px, 109px 109px,100% 6px, 109px 109px, 109px 109px;background-position: 54px 55px, 0px 0px, 0px 0px, 0px 0px, 0px 0px;",
    "background: linear-gradient(45deg, #dca 12%, transparent 0, transparent 88%, #dca 0),linear-gradient(135deg, transparent 37%, #a85 0, #a85 63%, transparent 0),linear-gradient(45deg, transparent 37%, #dca 0, #dca 63%, transparent 0) #753;background-size: 25px 25px;",
    "background: linear-gradient(315deg, transparent 75%, #d45d55 0)-10px 0, linear-gradient(45deg, transparent 75%, #d45d55 0)-10px 0, linear-gradient(135deg, #a7332b 50%, transparent 0) 0 0, linear-gradient(45deg, #6a201b 50%, #561a16 0) 0 0 #561a16;background-size: 20px 20px;",
    "background: linear-gradient(#ffffff 50%, rgba(255,255,255,0) 0) 0 0, radial-gradient(circle closest-side, #FFFFFF 53%, rgba(255,255,255,0) 0) 0 0, radial-gradient(circle closest-side, #FFFFFF 50%, rgba(255,255,255,0) 0) 55px 0 #48B;background-size: 110px 200px;background-repeat: repeat-x;",
    "background:radial-gradient(circle farthest-side at 0% 50%,#fb1 23.5%,rgba(240,166,17,0) 0)21px 30px, radial-gradient(circle farthest-side at 0% 50%,#B71 24%,rgba(240,166,17,0) 0)19px 30px, linear-gradient(#fb1 14%,rgba(240,166,17,0) 0, rgba(240,166,17,0) 85%,#fb1 0)0 0, linear-gradient(150deg,#fb1 24%,#B71 0,#B71 26%,rgba(240,166,17,0) 0,rgba(240,166,17,0) 74%,#B71 0,#B71 76%,#fb1 0)0 0, linear-gradient(30deg,#fb1 24%,#B71 0,#B71 26%,rgba(240,166,17,0) 0,rgba(240,166,17,0) 74%,#B71 0,#B71 76%,#fb1 0)0 0, linear-gradient(90deg,#B71 2%,#fb1 0,#fb1 98%,#B71 0%)0 0 #fb1;background-size: 40px 60px;",
    "background-color: gray;background-image: linear-gradient(transparent 50%, rgba(255,255,255,.5) 50%);background-size: 50px 50px;",
    "background-color: gray;background-image: linear-gradient(90deg, transparent 50%, rgba(255,255,255,.5) 50%);background-size: 50px 50px;",
    "background-color: #026873;background-image: linear-gradient(90deg, rgba(255,255,255,.07) 50%, transparent 50%),linear-gradient(90deg, rgba(255,255,255,.13) 50%, transparent 50%),linear-gradient(90deg, transparent 50%, rgba(255,255,255,.17) 50%),linear-gradient(90deg, transparent 50%, rgba(255,255,255,.19) 50%);background-size: 13px, 29px, 37px, 53px;",
    "background-color: gray;background-image: repeating-linear-gradient(45deg, transparent, transparent 35px, rgba(255,255,255,.5) 35px, rgba(255,255,255,.5) 70px);",
    "background-color:white;background-image: linear-gradient(90deg, rgba(200,0,0,.5) 50%, transparent 50%),linear-gradient(rgba(200,0,0,.5) 50%, transparent 50%);background-size:50px 50px;",
    "background-color:#269;background-image: linear-gradient(white 2px, transparent 2px),linear-gradient(90deg, white 2px, transparent 2px),linear-gradient(rgba(255,255,255,.3) 1px, transparent 1px),linear-gradient(90deg, rgba(255,255,255,.3) 1px, transparent 1px);background-size: 100px 100px, 100px 100px, 20px 20px, 20px 20px;background-position:-2px -2px, -2px -2px, -1px -1px, -1px -1px;",
    "background-color: #fff;background-image:linear-gradient(90deg, transparent 79px, #abced4 79px, #abced4 81px, transparent 81px),linear-gradient(#eee .1em, transparent .1em);background-size: 100% 1.2em;",
    "background-color: hsl(34, 53%, 82%);background-image: repeating-linear-gradient(45deg, transparent 5px, hsla(197, 62%, 11%, 0.5) 5px, hsla(197, 62%, 11%, 0.5) 10px, hsla(5, 53%, 63%, 0) 10px, hsla(5, 53%, 63%, 0) 35px, hsla(5, 53%, 63%, 0.5) 35px, hsla(5, 53%, 63%, 0.5) 40px, hsla(197, 62%, 11%, 0.5) 40px, hsla(197, 62%, 11%, 0.5) 50px, hsla(197, 62%, 11%, 0) 50px, hsla(197, 62%, 11%, 0) 60px, hsla(5, 53%, 63%, 0.5) 60px, hsla(5, 53%, 63%, 0.5) 70px, hsla(35, 91%, 65%, 0.5) 70px, hsla(35, 91%, 65%, 0.5) 80px, hsla(35, 91%, 65%, 0) 80px, hsla(35, 91%, 65%, 0) 90px, hsla(5, 53%, 63%, 0.5) 90px, hsla(5, 53%, 63%, 0.5) 110px, hsla(5, 53%, 63%, 0) 110px, hsla(5, 53%, 63%, 0) 120px, hsla(197, 62%, 11%, 0.5) 120px, hsla(197, 62%, 11%, 0.5) 140px),repeating-linear-gradient(135deg, transparent 5px, hsla(197, 62%, 11%, 0.5) 5px, hsla(197, 62%, 11%, 0.5) 10px, hsla(5, 53%, 63%, 0) 10px, hsla(5, 53%, 63%, 0) 35px, hsla(5, 53%, 63%, 0.5) 35px, hsla(5, 53%, 63%, 0.5) 40px, hsla(197, 62%, 11%, 0.5) 40px, hsla(197, 62%, 11%, 0.5) 50px, hsla(197, 62%, 11%, 0) 50px, hsla(197, 62%, 11%, 0) 60px, hsla(5, 53%, 63%, 0.5) 60px, hsla(5, 53%, 63%, 0.5) 70px, hsla(35, 91%, 65%, 0.5) 70px, hsla(35, 91%, 65%, 0.5) 80px, hsla(35, 91%, 65%, 0) 80px, hsla(35, 91%, 65%, 0) 90px, hsla(5, 53%, 63%, 0.5) 90px, hsla(5, 53%, 63%, 0.5) 110px, hsla(5, 53%, 63%, 0) 110px, hsla(5, 53%, 63%, 0) 140px, hsla(197, 62%, 11%, 0.5) 140px, hsla(197, 62%, 11%, 0.5) 160px);",
    "background-color: hsl(2, 57%, 40%);background-image: repeating-linear-gradient(transparent, transparent 50px, rgba(0,0,0,.4) 50px, rgba(0,0,0,.4) 53px, transparent 53px, transparent 63px, rgba(0,0,0,.4) 63px, rgba(0,0,0,.4) 66px, transparent 66px, transparent 116px, rgba(0,0,0,.5) 116px, rgba(0,0,0,.5) 166px, rgba(255,255,255,.2) 166px, rgba(255,255,255,.2) 169px, rgba(0,0,0,.5) 169px, rgba(0,0,0,.5) 179px, rgba(255,255,255,.2) 179px, rgba(255,255,255,.2) 182px, rgba(0,0,0,.5) 182px, rgba(0,0,0,.5) 232px, transparent 232px),repeating-linear-gradient(270deg, transparent, transparent 50px, rgba(0,0,0,.4) 50px, rgba(0,0,0,.4) 53px, transparent 53px, transparent 63px, rgba(0,0,0,.4) 63px, rgba(0,0,0,.4) 66px, transparent 66px, transparent 116px, rgba(0,0,0,.5) 116px, rgba(0,0,0,.5) 166px, rgba(255,255,255,.2) 166px, rgba(255,255,255,.2) 169px, rgba(0,0,0,.5) 169px, rgba(0,0,0,.5) 179px, rgba(255,255,255,.2) 179px, rgba(255,255,255,.2) 182px, rgba(0,0,0,.5) 182px, rgba(0,0,0,.5) 232px, transparent 232px),repeating-linear-gradient(125deg, transparent, transparent 2px, rgba(0,0,0,.2) 2px, rgba(0,0,0,.2) 3px, transparent 3px, transparent 5px, rgba(0,0,0,.2) 5px);",
    "background-color: #eee;background-image: linear-gradient(45deg, black 25%, transparent 25%, transparent 75%, black 75%, black),linear-gradient(-45deg, black 25%, transparent 25%, transparent 75%, black 75%, black);background-size: 60px 60px;",
    "background-color: #eee;background-image: linear-gradient(45deg, black 25%, transparent 25%, transparent 75%, black 75%, black),linear-gradient(45deg, black 25%, transparent 25%, transparent 75%, black 75%, black);background-size: 60px 60px;background-position: 0 0, 30px 30px;",
    "background:linear-gradient(-45deg, white 25%, transparent 25%, transparent 75%, black 75%, black) 0 0, linear-gradient(-45deg, black 25%, transparent 25%, transparent 75%, white 75%, white) 1em 1em, linear-gradient(45deg, black 17%, transparent 17%, transparent 25%, black 25%, black 36%, transparent 36%, transparent 64%, black 64%, black 75%, transparent 75%, transparent 83%, black 83%) 1em 1em;background-color: white;background-size: 2em 2em;",
    "background-color:#001;background-image: radial-gradient(white 15%, transparent 16%),radial-gradient(white 15%, transparent 16%);background-size: 60px 60px;background-position: 0 0, 30px 30px;",
    "background-color:#556;background-image: linear-gradient(30deg, #445 12%, transparent 12.5%, transparent 87%, #445 87.5%, #445),linear-gradient(150deg, #445 12%, transparent 12.5%, transparent 87%, #445 87.5%, #445),linear-gradient(30deg, #445 12%, transparent 12.5%, transparent 87%, #445 87.5%, #445),linear-gradient(150deg, #445 12%, transparent 12.5%, transparent 87%, #445 87.5%, #445),linear-gradient(60deg, #99a 25%, transparent 25.5%, transparent 75%, #99a 75%, #99a),linear-gradient(60deg, #99a 25%, transparent 25.5%, transparent 75%, #99a 75%, #99a);background-size:80px 140px;background-position: 0 0, 0 0, 40px 70px, 40px 70px, 0 0, 40px 70px;",
    "background-color:silver;background-image:radial-gradient(circle at 100% 150%, silver 24%, white 24%, white 28%, silver 28%, silver 36%, white 36%, white 40%, transparent 40%, transparent),radial-gradient(circle at 0    150%, silver 24%, white 24%, white 28%, silver 28%, silver 36%, white 36%, white 40%, transparent 40%, transparent),radial-gradient(circle at 50%  100%, white 10%, silver 10%, silver 23%, white 23%, white 30%, silver 30%, silver 43%, white 43%, white 50%, silver 50%, silver 63%, white 63%, white 71%, transparent 71%, transparent),radial-gradient(circle at 100% 50%, white 5%, silver 5%, silver 15%, white 15%, white 20%, silver 20%, silver 29%, white 29%, white 34%, silver 34%, silver 44%, white 44%, white 49%, transparent 49%, transparent),radial-gradient(circle at 0    50%, white 5%, silver 5%, silver 15%, white 15%, white 20%, silver 20%, silver 29%, white 29%, white 34%, silver 34%, silver 44%, white 44%, white 49%, transparent 49%, transparent);background-size: 100px 50px;",
    "background-color: silver;background-image: linear-gradient(335deg, #b00 23px, transparent 23px),linear-gradient(155deg, #d00 23px, transparent 23px),linear-gradient(335deg, #b00 23px, transparent 23px),linear-gradient(155deg, #d00 23px, transparent 23px);background-size: 58px 58px;background-position: 0px 2px, 4px 35px, 29px 31px, 34px 6px;",
    "background-color:#def;background-image: radial-gradient(closest-side, transparent 98%, rgba(0,0,0,.3) 99%),radial-gradient(closest-side, transparent 98%, rgba(0,0,0,.3) 99%);background-size:80px 80px;background-position:0 0, 40px 40px;",
    "background-image:radial-gradient(closest-side, transparent 0%, transparent 75%, #B6CC66 76%, #B6CC66 85%, #EDFFDB 86%, #EDFFDB 94%, #FFFFFF 95%, #FFFFFF 103%, #D9E6A7 104%, #D9E6A7 112%, #798B3C 113%, #798B3C 121%, #FFFFFF 122%, #FFFFFF 130%, #E0EAD7 131%, #E0EAD7 140%),radial-gradient(closest-side, transparent 0%, transparent 75%, #B6CC66 76%, #B6CC66 85%, #EDFFDB 86%, #EDFFDB 94%, #FFFFFF 95%, #FFFFFF 103%, #D9E6A7 104%, #D9E6A7 112%, #798B3C 113%, #798B3C 121%, #FFFFFF 122%, #FFFFFF 130%, #E0EAD7 131%, #E0EAD7 140%);background-size: 110px 110px;background-color: #C8D3A7;background-position: 0 0, 55px 55px;",
    "background:linear-gradient(324deg, #232927 4%,   transparent 4%) -70px 43px, linear-gradient( 36deg, #232927 4%,   transparent 4%) 30px 43px, linear-gradient( 72deg, #e3d7bf 8.5%, transparent 8.5%) 30px 43px, linear-gradient(288deg, #e3d7bf 8.5%, transparent 8.5%) -70px 43px, linear-gradient(216deg, #e3d7bf 7.5%, transparent 7.5%) -70px 23px, linear-gradient(144deg, #e3d7bf 7.5%, transparent 7.5%) 30px 23px, linear-gradient(324deg, #232927 4%,   transparent 4%) -20px 93px, linear-gradient( 36deg, #232927 4%,   transparent 4%) 80px 93px, linear-gradient( 72deg, #e3d7bf 8.5%, transparent 8.5%) 80px 93px, linear-gradient(288deg, #e3d7bf 8.5%, transparent 8.5%) -20px 93px, linear-gradient(216deg, #e3d7bf 7.5%, transparent 7.5%) -20px 73px, linear-gradient(144deg, #e3d7bf 7.5%, transparent 7.5%) 80px 73px;background-color: #232927;background-size: 100px 100px;",
    "background:radial-gradient(circle at 50% 59%, #D2CAAB 3%, #364E27 4%, #364E27 11%, rgba(54,78,39,0) 12%, rgba(54,78,39,0)) 50px 0, radial-gradient(circle at 50% 41%, #364E27 3%, #D2CAAB 4%, #D2CAAB 11%, rgba(210,202,171,0) 12%, rgba(210,202,171,0)) 50px 0, radial-gradient(circle at 50% 59%, #D2CAAB 3%, #364E27 4%, #364E27 11%, rgba(54,78,39,0) 12%, rgba(54,78,39,0)) 0 50px, radial-gradient(circle at 50% 41%, #364E27 3%, #D2CAAB 4%, #D2CAAB 11%, rgba(210,202,171,0) 12%, rgba(210,202,171,0)) 0 50px, radial-gradient(circle at 100% 50%, #D2CAAB 16%, rgba(210,202,171,0) 17%),radial-gradient(circle at 0% 50%, #364E27 16%, rgba(54,78,39,0) 17%),radial-gradient(circle at 100% 50%, #D2CAAB 16%, rgba(210,202,171,0) 17%) 50px 50px, radial-gradient(circle at 0% 50%, #364E27 16%, rgba(54,78,39,0) 17%) 50px 50px;background-color:#63773F;background-size:100px 100px;",
    "background:radial-gradient(circle, transparent 20%, slategray 20%, slategray 80%, transparent 80%, transparent),radial-gradient(circle, transparent 20%, slategray 20%, slategray 80%, transparent 80%, transparent) 50px 50px, linear-gradient(#A8B1BB 8px, transparent 8px) 0 -4px, linear-gradient(90deg, #A8B1BB 8px, transparent 8px) -4px 0;background-color: slategray;background-size:100px 100px, 100px 100px, 50px 50px, 50px 50px;",
    "background:radial-gradient(circle at 100% 50%, transparent 20%, rgba(255,255,255,.3) 21%, rgba(255,255,255,.3) 34%, transparent 35%, transparent),radial-gradient(circle at 0% 50%, transparent 20%, rgba(255,255,255,.3) 21%, rgba(255,255,255,.3) 34%, transparent 35%, transparent) 0 -50px;background-color: slategray;background-size:75px 100px;",
    "background-color: #FF7D9D;background-size: 58px 58px;background-position: 0px 2px, 4px 35px, 29px 31px, 33px 6px, 0px 36px, 4px 2px, 29px 6px, 33px 30px;background-image:linear-gradient(335deg, #C90032 23px, transparent 23px),linear-gradient(155deg, #C90032 23px, transparent 23px),linear-gradient(335deg, #C90032 23px, transparent 23px),linear-gradient(155deg, #C90032 23px, transparent 23px),linear-gradient(335deg, #C90032 10px, transparent 10px),linear-gradient(155deg, #C90032 10px, transparent 10px),linear-gradient(335deg, #C90032 10px, transparent 10px),linear-gradient(155deg, #C90032 10px, transparent 10px);",
    "background-color: #6d695c;background-image:repeating-linear-gradient(120deg, rgba(255,255,255,.1), rgba(255,255,255,.1) 1px, transparent 1px, transparent 60px),repeating-linear-gradient(60deg, rgba(255,255,255,.1), rgba(255,255,255,.1) 1px, transparent 1px, transparent 60px),linear-gradient(60deg, rgba(0,0,0,.1) 25%, transparent 25%, transparent 75%, rgba(0,0,0,.1) 75%, rgba(0,0,0,.1)),linear-gradient(120deg, rgba(0,0,0,.1) 25%, transparent 25%, transparent 75%, rgba(0,0,0,.1) 75%, rgba(0,0,0,.1));background-size: 70px 120px;",
    "background:radial-gradient(circle closest-side at 60% 43%, #b03 26%, rgba(187,0,51,0) 27%),radial-gradient(circle closest-side at 40% 43%, #b03 26%, rgba(187,0,51,0) 27%),radial-gradient(circle closest-side at 40% 22%, #d35 45%, rgba(221,51,85,0) 46%),radial-gradient(circle closest-side at 60% 22%, #d35 45%, rgba(221,51,85,0) 46%),radial-gradient(circle closest-side at 50% 35%, #d35 30%, rgba(221,51,85,0) 31%),radial-gradient(circle closest-side at 60% 43%, #b03 26%, rgba(187,0,51,0) 27%) 50px 50px, radial-gradient(circle closest-side at 40% 43%, #b03 26%, rgba(187,0,51,0) 27%) 50px 50px, radial-gradient(circle closest-side at 40% 22%, #d35 45%, rgba(221,51,85,0) 46%) 50px 50px, radial-gradient(circle closest-side at 60% 22%, #d35 45%, rgba(221,51,85,0) 46%) 50px 50px, radial-gradient(circle closest-side at 50% 35%, #d35 30%, rgba(221,51,85,0) 31%) 50px 50px;background-color:#b03;background-size:100px 100px;",
    "background:radial-gradient(black 15%, transparent 16%) 0 0, radial-gradient(black 15%, transparent 16%) 8px 8px, radial-gradient(rgba(255,255,255,.1) 15%, transparent 20%) 0 1px, radial-gradient(rgba(255,255,255,.1) 15%, transparent 20%) 8px 9px;background-color:#282828;background-size:16px 16px;",
    "background:linear-gradient(27deg, #151515 5px, transparent 5px) 0 5px, linear-gradient(207deg, #151515 5px, transparent 5px) 10px 0px, linear-gradient(27deg, #222 5px, transparent 5px) 0px 10px, linear-gradient(207deg, #222 5px, transparent 5px) 10px 5px, linear-gradient(90deg, #1b1b1b 10px, transparent 10px),linear-gradient(#1d1d1d 25%, #1a1a1a 25%, #1a1a1a 50%, transparent 50%, transparent 75%, #242424 75%, #242424);background-color: #131313;background-size: 20px 20px;",
    "background:radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.15) 30%, rgba(255,255,255,.3) 32%, rgba(255,255,255,0) 33%) 0 0, radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.1) 11%, rgba(255,255,255,.3) 13%, rgba(255,255,255,0) 14%) 0 0, radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.2) 17%, rgba(255,255,255,.43) 19%, rgba(255,255,255,0) 20%) 0 110px, radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.2) 11%, rgba(255,255,255,.4) 13%, rgba(255,255,255,0) 14%) -130px -170px, radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.2) 11%, rgba(255,255,255,.4) 13%, rgba(255,255,255,0) 14%) 130px 370px, radial-gradient(rgba(255,255,255,0) 0, rgba(255,255,255,.1) 11%, rgba(255,255,255,.2) 13%, rgba(255,255,255,0) 14%) 0 0, linear-gradient(45deg, #343702 0%, #184500 20%, #187546 30%, #006782 40%, #0b1284 50%, #760ea1 60%, #83096e 70%, #840b2a 80%, #b13e12 90%, #e27412 100%);background-size: 470px 470px, 970px 970px, 410px 410px, 610px 610px, 530px 530px, 730px 730px, 100% 100%;background-color: #840b2a;",
    "background-color:white;background-image:radial-gradient(midnightblue 9px, transparent 10px),repeating-radial-gradient(midnightblue 0, midnightblue 4px, transparent 5px, transparent 20px, midnightblue 21px, midnightblue 25px, transparent 26px, transparent 50px);background-size: 30px 30px, 90px 90px;background-position: 0 0;",
    "background-color:black;background-image:radial-gradient(white, rgba(255,255,255,.2) 2px, transparent 40px),radial-gradient(white, rgba(255,255,255,.15) 1px, transparent 30px),radial-gradient(white, rgba(255,255,255,.1) 2px, transparent 40px),radial-gradient(rgba(255,255,255,.4), rgba(255,255,255,.1) 2px, transparent 30px);background-size: 550px 550px, 350px 350px, 250px 250px, 150px 150px;background-position: 0 0, 40px 60px, 130px 270px, 70px 100px;",
    "background:radial-gradient(hsl(0, 100%, 27%) 4%, hsl(0, 100%, 18%) 9%, hsla(0, 100%, 20%, 0) 9%) 0 0, radial-gradient(hsl(0, 100%, 27%) 4%, hsl(0, 100%, 18%) 8%, hsla(0, 100%, 20%, 0) 10%) 50px 50px, radial-gradient(hsla(0, 100%, 30%, 0.8) 20%, hsla(0, 100%, 20%, 0)) 50px 0, radial-gradient(hsla(0, 100%, 30%, 0.8) 20%, hsla(0, 100%, 20%, 0)) 0 50px, radial-gradient(hsla(0, 100%, 20%, 1) 35%, hsla(0, 100%, 20%, 0) 60%) 50px 0, radial-gradient(hsla(0, 100%, 20%, 1) 35%, hsla(0, 100%, 20%, 0) 60%) 100px 50px, radial-gradient(hsla(0, 100%, 15%, 0.7), hsla(0, 100%, 20%, 0)) 0 0, radial-gradient(hsla(0, 100%, 15%, 0.7), hsla(0, 100%, 20%, 0)) 50px 50px, linear-gradient(45deg, hsla(0, 100%, 20%, 0) 49%, hsla(0, 100%, 0%, 1) 50%, hsla(0, 100%, 20%, 0) 70%) 0 0, linear-gradient(-45deg, hsla(0, 100%, 20%, 0) 49%, hsla(0, 100%, 0%, 1) 50%, hsla(0, 100%, 20%, 0) 70%) 0 0;background-color: #300;background-size: 100px 100px;",
    "background:linear-gradient(135deg, #708090 21px, #d9ecff 22px, #d9ecff 24px, transparent 24px, transparent 67px, #d9ecff 67px, #d9ecff 69px, transparent 69px),linear-gradient(225deg, #708090 21px, #d9ecff 22px, #d9ecff 24px, transparent 24px, transparent 67px, #d9ecff 67px, #d9ecff 69px, transparent 69px)0 64px;background-color:#708090;background-size: 64px 128px;",
    "background:linear-gradient(135deg, #ECEDDC 25%, transparent 25%) -50px 0, linear-gradient(225deg, #ECEDDC 25%, transparent 25%) -50px 0, linear-gradient(315deg, #ECEDDC 25%, transparent 25%),linear-gradient(45deg, #ECEDDC 25%, transparent 25%);background-size: 100px 100px;background-color: #EC173A;",
    "background:linear-gradient(45deg, #92baac 45px, transparent 45px)64px 64px, linear-gradient(45deg, #92baac 45px, transparent 45px,transparent 91px, #e1ebbd 91px, #e1ebbd 135px, transparent 135px),linear-gradient(-45deg, #92baac 23px, transparent 23px, transparent 68px,#92baac 68px,#92baac 113px,transparent 113px,transparent 158px,#92baac 158px);background-color:#e1ebbd;background-size: 128px 128px;",
    "background:linear-gradient(63deg, #999 23%, transparent 23%) 7px 0,linear-gradient(63deg, transparent 74%, #999 78%),linear-gradient(63deg, transparent 34%, #999 38%, #999 58%, transparent 62%),#444;background-size: 16px 48px;",
    "background:#36c;background:linear-gradient(115deg, transparent 75%, rgba(255,255,255,.8) 75%) 0 0,linear-gradient(245deg, transparent 75%, rgba(255,255,255,.8) 75%) 0 0,linear-gradient(115deg, transparent 75%, rgba(255,255,255,.8) 75%) 7px -15px,linear-gradient(245deg, transparent 75%, rgba(255,255,255,.8) 75%) 7px -15px,#36c;background-size: 15px 30px;",
    "background:radial-gradient(circle at 0% 50%, rgba(96, 16, 48, 0) 9px, #613 10px, rgba(96, 16, 48, 0) 11px) 0px 10px,radial-gradient(at 100% 100%,rgba(96, 16, 48, 0) 9px, #613 10px, rgba(96, 16, 48, 0) 11px),#8a3;background-size: 20px 20px;",
    "background-image:linear-gradient(to top, #a18cd1 0%, #fbc2eb 100%)",
    "background-image:linear-gradient(to top, #fbc2eb 0%, #a6c1ee 100%)",
    "background-image:linear-gradient(120deg, #a6c0fe 0%, #f68084 100%)",
    "background-image:linear-gradient(120deg, #e0c3fc 0%, #8ec5fc 100%)",
    "background-image:linear-gradient(to right, #fa709a 0%, #fee140 100%)",
    "background-image:linear-gradient(to top, #30cfd0 0%, #330867 100%)",
    "background-image:linear-gradient(to top, #a8edea 0%, #fed6e3 100%)",
    "background-image:linear-gradient(to top, #d299c2 0%, #fef9d7 100%)",
    "background-image:linear-gradient(to top, #fddb92 0%, #d1fdff 100%)",
    "background-image:linear-gradient(to top, #9890e3 0%, #b1f4cf 100%)",
    "background-image:linear-gradient(to top, #96fbc4 0%, #f9f586 100%)",
    "background-image:linear-gradient(to right, #eea2a2 0%, #bbc1bf 19%, #57c6e1 42%, #b49fda 79%, #7ac5d8 100%)",
    "background-image:linear-gradient(to top, #9795f0 0%, #fbc8d4 100%)",
    "background-image:linear-gradient(to top, #3f51b1 0%, #5a55ae 13%, #7b5fac 25%, #8f6aae 38%, #a86aa4 50%, #cc6b8e 62%, #f18271 75%, #f3a469 87%, #f7c978 100%)",
    "background-image:linear-gradient(to top, #f43b47 0%, #453a94 100%)",
    "background-image:linear-gradient(to top, #88d3ce 0%, #6e45e2 100%)",
    "background-image:linear-gradient(to top, #d9afd9 0%, #97d9e1 100%)",
    "background-image:linear-gradient(-20deg, #b721ff 0%, #21d4fd 100%)",
    "background-image:linear-gradient(60deg, #abecd6 0%, #fbed96 100%)",
    "background-image:linear-gradient(to top, #3b41c5 0%, #a981bb 49%, #ffc8a9 100%)",
    "background-image:linear-gradient(to top, #0fd850 0%, #f9f047 100%)",
    "background-image:linear-gradient(to top, #d5dee7 0%, #ffafbd 0%, #c9ffbf 100%)",
    "background-image:linear-gradient(to top, #65bd60 0%, #5ac1a8 25%, #3ec6ed 50%, #b7ddb7 75%, #fef381 100%)",
    "background-image:linear-gradient(to top, #50cc7f 0%, #f5d100 100%)",
    "background-image:linear-gradient(to top, #df89b5 0%, #bfd9fe 100%)",
    "background-image:linear-gradient(to top, #e14fad 0%, #f9d423 100%)",
    "background-image:linear-gradient(to right, #ec77ab 0%, #7873f5 100%)",
    "background-image:linear-gradient(-225deg, #2CD8D5 0%, #C5C1FF 56%, #FFBAC3 100%)",
    "background-image:linear-gradient(-225deg, #5271C4 0%, #B19FFF 48%, #ECA1FE 100%)",
    "background-image:linear-gradient(-225deg, #FF3CAC 0%, #562B7C 52%, #2B86C5 100%)",
    "background-image:linear-gradient(-225deg, #69EACB 0%, #EACCF8 48%, #6654F1 100%)",
    "background-image:linear-gradient(-225deg, #231557 0%, #44107A 29%, #FF1361 67%, #FFF800 100%)"
];

export class Background {
    public element: HTMLElement;
    public ial: Record<string, string>;
    private imgElement: HTMLImageElement;
    private iconElement: HTMLElement;
    private actionElements: NodeListOf<Element>;
    private tagsElement: HTMLElement;
    private transparentData = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    private dragOccurred = false;
    private savingTags = false;
    private cancelTagDrag?: () => void;
    private tagError?: string;
    private savingCover = false;
    private coverRequest = 0;
    private cancelPosition?: () => void;

    public cancelHeaderEdit() {
        this.cancelTagDrag?.();
        this.coverRequest++;
        this.cancelPosition?.();
    }

    constructor(protyle: IProtyle) {
        this.element = document.createElement("div");
        this.element.className = "protyle-background";
        this.element.innerHTML = `<div class="protyle-background__img">
    <img src="${this.transparentData}">
    <div class="protyle-icons">
        <span class="protyle-icon protyle-icon--first" style="position: relative;overflow: hidden"><input aria-label="${window.scribli.languages.upload}" class="ariaLabel b3-form__upload" type="file"><svg><use xlink:href="#iconUpload"></use></svg></span>
        <span class="protyle-icon ariaLabel" data-type="link" aria-label="${window.scribli.languages.link}"><svg><use xlink:href="#iconLink"></use></svg></span>
        <span class="protyle-icon ariaLabel" data-type="asset" aria-label="${window.scribli.languages.assets}"><svg><use xlink:href="#iconImage"></use></svg></span>
        <span class="protyle-icon ariaLabel" data-type="show-random" aria-label="${window.scribli.languages.builtIn}"><svg><use xlink:href="#iconRefresh"></use></svg></span>
        <span class="protyle-icon ariaLabel fn__none" data-type="position" aria-label="${window.scribli.languages.dragPosition}"><svg><use xlink:href="#iconMove"></use></svg></span>
        <span class="protyle-icon protyle-icon--last ariaLabel" data-type="remove" aria-label="${window.scribli.languages.remove}"><svg><use xlink:href="#iconTrashcan"></use></svg></span>
    </div>
    <div class="protyle-icons fn__none"><span class="protyle-icon protyle-icon--text">${window.scribli.languages.dragPosition}</span></div>
    <div class="protyle-icons fn__none" style="opacity: .86;">
        <span class="protyle-icon protyle-icon--first" data-type="cancel">${window.scribli.languages.cancel}</span>
        <span class="protyle-icon protyle-icon--last" data-type="confirm">${window.scribli.languages.confirm}</span>
    </div>
</div>
<div class="protyle-background__ia">
    <div class="protyle-background__icon" data-menu="true" data-type="open-emoji"></div>
    <div class="b3-chips b3-chips__doctag fn__none"></div>
    <div class="protyle-background__action">
        <button class="b3-button b3-button--cancel" data-menu="true" data-type="tag">
            <svg><use xlink:href="#iconTags"></use></svg>
            ${window.scribli.languages.addTag}
        </button>
        <button class="b3-button b3-button--cancel" data-type="icon">
            <svg><use xlink:href="#iconEmoji"></use></svg>
            ${window.scribli.languages.addIcon}
        </button>
        <button class="b3-button b3-button--cancel" data-type="random">
            <svg><use xlink:href="#iconImage"></use></svg>
            ${window.scribli.languages.titleBg}
        </button>
    </div>
</div>`;
        this.tagsElement = this.element.querySelector(".b3-chips") as HTMLElement;
        this.iconElement = this.element.querySelector(".protyle-background__icon") as HTMLElement;
        this.iconElement.tabIndex = 0;
        this.iconElement.setAttribute("role", "button");
        this.iconElement.setAttribute("aria-label", window.scribli.languages.emoji);
        this.iconElement.onkeydown = event => {
            if (!["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) this.iconElement.click();
        };
        this.imgElement = this.element.querySelector(".protyle-background__img img") as HTMLImageElement;
        this.actionElements = this.element.querySelectorAll(".protyle-background__action:not(.fn__flex-center) .b3-button");

        const img = this.imgElement;
        const controls = img.parentElement.querySelectorAll<HTMLElement>(".protyle-icons");
        const positionButton = controls[0].querySelector<HTMLElement>('[data-type="position"]');
        const lang = window.scribli.languages;
        let coverError: string;
        const snapshot = () => ({id: protyle.block.rootID, cover: this.ial["title-img"] || ""});
        const saveCover = async (style: string, before = snapshot(), error?: Element) => {
            if (this.savingCover) return false;
            const fail = (message: string) => {
                if (error) error.textContent = message;
                else coverError = showMessage(message, 4000, "error", coverError);
                return false;
            };
            const valid = () => this.element.isConnected && !protyle.disabled && before.id === protyle.block.rootID &&
                before.cover === (this.ial["title-img"] || "");
            if (!valid()) return fail(lang.coverChanged);
            this.coverRequest++;
            if (coverError) {
                hideMessage(coverError);
                coverError = undefined;
            }
            if (style === before.cover) return true;
            this.savingCover = true;
            this.element.setAttribute("aria-busy", "true");
            try {
                const result = await fetchSyncPost("/api/attr/setBlockAttrs", {
                    id: before.id, attrs: {"title-img": style}
                }, undefined, true);
                if (result.code) return fail(result.msg || lang.coverSaveFailed);
                if (this.element.isConnected && before.id === protyle.block.rootID &&
                    (this.ial["title-img"] || "") === before.cover) {
                    if (style) this.ial["title-img"] = style;
                    else delete this.ial["title-img"];
                    this.render(this.ial, before.id);
                }
                return true;
            } catch {
                return fail(lang.coverSaveFailed);
            } finally {
                this.savingCover = false;
                this.element.removeAttribute("aria-busy");
            }
        };
        const upload = (files: FileList | File[], input?: HTMLInputElement) => {
            if (protyle.disabled || this.savingCover || !files[0]?.type.startsWith("image/")) return;
            const before = snapshot();
            const request = ++this.coverRequest;
            uploadFiles(protyle, [files[0]], input, responseText => {
                if (request !== this.coverRequest) return;
                try {
                    const result = JSON.parse(responseText);
                    const url = Object.values(result.data?.succMap || {})[0];
                    if (result.code || !url) throw new Error();
                    void saveCover(`background-image:url("${url}")`, before);
                } catch {
                    coverError = showMessage(lang.coverSaveFailed, 4000, "error", coverError);
                }
            });
        };
        const setPosition = (value: number) => {
            img.style.objectPosition = `center ${Math.min(100, Math.max(0, value)).toFixed(2)}%`;
        };
        const positionY = () => {
            const offset = img.style.objectPosition.split(" ")[1];
            const overflow = img.naturalHeight * img.clientWidth / img.naturalWidth - img.clientHeight;
            if (offset?.endsWith("px") && overflow > 0) return -parseFloat(offset) / overflow * 100;
            return offset?.endsWith("%") ? parseFloat(offset) : 50;
        };
        controls.forEach(group => group.querySelectorAll<HTMLElement>("[data-type]").forEach(button => {
            button.tabIndex = 0;
            button.setAttribute("role", "button");
            button.onkeydown = event => {
                if (!["Enter", " "].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) button.click();
            };
        }));
        let endDrag: () => void;
        const exitPosition = () => {
            endDrag?.();
            this.cancelPosition = undefined;
            img.style.cursor = "";
            controls[0].classList.remove("fn__none");
            controls[1].classList.add("fn__none");
            controls[2].classList.add("fn__none");
        };
        this.element.addEventListener("keydown", event => {
            if (!this.cancelPosition || !["Escape", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape" || protyle.disabled) {
                this.cancelPosition();
                positionButton.focus();
                return;
            }
            const delta = (event.shiftKey ? 10 : 1) * (event.key === "ArrowUp" ? -1 : 1);
            setPosition(event.key === "Home" ? 0 : event.key === "End" ? 100 : positionY() + delta);
        });
        this.element.addEventListener("dragover", async (event) => {
            event.preventDefault();
        });
        this.element.addEventListener("drop", event => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            upload(event.dataTransfer.files);
        });
        this.imgElement.addEventListener("mousedown", (event: MouseEvent & { target: HTMLElement }) => {
            event.preventDefault();
            if (!this.cancelPosition || protyle.disabled || event.button !== 0) {
                return;
            }
            const y = event.clientY;
            const documentSelf = document;
            const height = this.imgElement.naturalHeight * this.imgElement.clientWidth / this.imgElement.naturalWidth - this.imgElement.clientHeight;
            if (!Number.isFinite(height) || height <= 0) return;
            const originalPositionY = positionY();
            documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                if (protyle.disabled) return this.cancelPosition?.();
                setPosition((y - moveEvent.clientY) / height * 100 + originalPositionY);
                moveEvent.preventDefault();
            };

            endDrag = () => {
                window.removeEventListener("blur", endDrag);
                documentSelf.onmousemove = null;
                documentSelf.onmouseup = null;
                endDrag = undefined;
            };
            documentSelf.onmouseup = endDrag;
            window.addEventListener("blur", endDrag);
        });
        this.element.querySelector("input").addEventListener("change", (event: InputEvent & {
            target: HTMLInputElement
        }) => {
            if (event.target.files.length === 0) {
                return;
            }
            upload(event.target.files, event.target);
        });
        this.element.addEventListener("click", (event) => {
            if (this.dragOccurred) {
                this.dragOccurred = false;
                return;
            }
            let target = event.target as HTMLElement;
            hideElements(["gutter"], protyle);

            while (target && !target.isEqualNode(this.element)) {
                const type = target.getAttribute("data-type");
                if (target.tagName === "IMG" && target.parentElement.classList.contains("protyle-background__img")) {
                    const imgSrc = target.getAttribute("src");
                    if (event.detail > 1 && !imgSrc.startsWith("data:image/png;base64")) {
                        previewImages([imgSrc]);
                        event.preventDefault();
                        event.stopPropagation();
                    }
                    window.scribli.menus.menu.remove();
                    break;
                } else if (type === "position" && !protyle.disabled) {
                    this.coverRequest++;
                    const initial = img.style.objectPosition;
                    this.cancelPosition = () => {
                        exitPosition();
                        img.style.objectPosition = initial;
                    };
                    const iconElements = this.element.firstElementChild.querySelectorAll(".protyle-icons");
                    iconElements[0].classList.add("fn__none");
                    iconElements[1].classList.remove("fn__none");
                    iconElements[2].classList.remove("fn__none");
                    this.imgElement.style.cursor = "move";
                    controls[2].querySelector<HTMLElement>('[data-type="confirm"]').focus();
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "cancel" || type === "confirm") {
                    const draft = img.style.objectPosition;
                    this.cancelPosition?.();
                    if (type === "confirm" && !protyle.disabled && draft !== img.style.objectPosition) {
                        void saveCover(`background-image:url("${img.getAttribute("src")}");object-position:${draft}`);
                    }
                    positionButton.focus();
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if ((type === "open-emoji" || type === "icon") && !protyle.disabled) {
                    const rect = target.getBoundingClientRect();
                    const id = protyle.block.rootID;
                    const before = this.ial.icon;
                    openEmojiPanel(id, "doc", {
                        x: rect.left,
                        y: rect.bottom,
                        h: rect.height,
                        w: rect.width
                    }, emoji => {
                        if (!this.element.isConnected || protyle.block.rootID !== id) return;
                        if (this.ial.icon === before) {
                            this.ial.icon = emoji;
                            this.render(this.ial, id);
                        }
                        protyle.model?.parent.setDocIcon(emoji);
                    }, target.querySelector("img"), undefined, () => !protyle.disabled &&
                        this.element.isConnected && protyle.block.rootID === id && this.ial.icon === before);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "show-random" && !protyle.disabled) {
                    const before = snapshot();
                    const dialog = new Dialog({
                        title: window.scribli.languages.builtIn,
                        content: "",
                        width: "min(92vw, 912px)",
                        height: isMobile() ? "80vh" : "70vh",
                    });
                    dialog.element.setAttribute("data-key", Constants.DIALOG_BACKGROUNDRANDOM);

                    let html = "";
                    bgs.forEach((item: string, index: number) => {
                        html += `<button aria-label="${lang.builtIn} ${index + 1}" data-index="${index}" style="height: 128px;${item}" class="b3-card"></button>`;
                    });
                    dialog.element.querySelector(".b3-dialog__body").innerHTML = `<div class="b3-cards" style="padding: 16px">${html}</div>`;
                    dialog.element.addEventListener("click", async (event) => {
                        const target = event.target as HTMLElement;
                        if (target.classList.contains("b3-card")) {
                            if (this.savingCover) return;
                            dialog.setCloseDisabled(true);
                            const saved = await saveCover(bgs[Number(target.dataset.index)], before);
                            dialog.setCloseDisabled(false);
                            if (saved) dialog.destroy();
                        }
                    });

                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "random" && !protyle.disabled) {
                    void saveCover(bgs[getRandom(0, bgs.length - 1)]);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "asset" && !protyle.disabled) {
                    const before = snapshot();
                    const rect = target.getBoundingClientRect();
                    assetMenu(protyle, {
                        x: target.parentElement.getBoundingClientRect().right,
                        y: rect.bottom + 8,
                        isLeft: true,
                    }, (url) => {
                        void saveCover(`background-image:url("${url}")`, before);
                    }, Constants.SCRIBLI_ASSETS_IMAGE);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "remove" && !protyle.disabled) {
                    void saveCover("");
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "tag" && !protyle.disabled) {
                    this.openTag(protyle, target);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "link" && !protyle.disabled) {
                    const before = snapshot();
                    const dialog = new Dialog({
                        title: window.scribli.languages.link,
                        width: "min(92vw, 520px)",
                        content: `<div class="b3-dialog__content">
        <input class="b3-text-field fn__block" aria-label="${lang.imageURL}">
        <div class="ft__error ft__breakword" role="alert"></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
                    });
                    dialog.element.setAttribute("data-key", Constants.DIALOG_BACKGROUNDLINK);
                    const btnsElement = dialog.element.querySelectorAll<HTMLButtonElement>(".b3-button");
                    const input = dialog.element.querySelector("input");
                    const error = dialog.element.querySelector('[role="alert"]');
                    input.value = img.src.startsWith("data:") ? "" : img.getAttribute("src");
                    btnsElement[0].addEventListener("click", () => {
                        dialog.destroy();
                    });
                    btnsElement[1].addEventListener("click", async () => {
                        const url = input.value.trim();
                        if (!url || url.includes('"')) {
                            error.textContent = lang.coverUrlRequired;
                            input.focus();
                            return;
                        }
                        if (url === img.getAttribute("src")) return dialog.destroy();
                        dialog.setCloseDisabled(true);
                        input.disabled = btnsElement[0].disabled = btnsElement[1].disabled = true;
                        const saved = await saveCover(`background-image:url("${url}")`, before, error);
                        dialog.setCloseDisabled(false);
                        if (saved) return dialog.destroy();
                        input.disabled = btnsElement[0].disabled = btnsElement[1].disabled = false;
                        btnsElement[1].textContent = lang.retry;
                        input.focus();
                    });
                    input.onkeydown = key => {
                        if (key.key !== "Enter" || key.isComposing) return;
                        key.preventDefault();
                        key.stopPropagation();
                        btnsElement[1].click();
                    };
                    input.select();
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "open-search") {
                    openGlobalSearch(protyle.app, `#${target.textContent}#`, !window.scribli.ctrlIsPressed, {method: 0});
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "remove-tag" && !protyle.disabled) {
                    const name = target.parentElement.textContent.trim();
                    void this.saveTags(protyle, this.getTags().filter(tag => tag !== name));
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                }
                target = target.parentElement;
            }
        });

        this.tagsElement.addEventListener("keydown", event => {
            const chip = (event.target as HTMLElement).closest<HTMLElement>(".b3-chip");
            if (!chip) return;
            const tags = this.getTags();
            const index = tags.indexOf(chip.textContent.trim());
            if (index < 0) return;
            if (["Enter", " "].includes(event.key) && event.target === chip) {
                if (!event.repeat) chip.click();
            } else if (!protyle.disabled && (event.key === "Delete" ||
                (event.target !== chip && ["Enter", " "].includes(event.key)))) {
                if (!event.repeat) {
                    tags.splice(index, 1);
                    void this.saveTags(protyle, tags, Math.min(index, tags.length - 1));
                }
            } else if (!protyle.disabled && event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
                const next = index + (event.key === "ArrowLeft" ? -1 : 1);
                if (next >= 0 && next < tags.length) {
                    [tags[index], tags[next]] = [tags[next], tags[index]];
                    void this.saveTags(protyle, tags, next);
                }
            } else return;
            event.preventDefault();
            event.stopPropagation();
        });
        this.element.addEventListener("mousedown", (event: MouseEvent) => {
            this.dragOccurred = false;
            if (protyle.disabled || this.savingTags || event.button !== 0) return;

            const target = event.target as HTMLElement;
            const chipElement = target.closest<HTMLElement>(".b3-chip");
            if (!chipElement || target.closest(".b3-chip__close")) return;
            const sibling = chipElement.nextElementSibling;

            event.preventDefault();

            const startX = event.clientX;
            const startY = event.clientY;
            const initialRect = chipElement.getBoundingClientRect();

            const offsetX = startX - initialRect.left;
            const offsetY = startY - initialRect.top;

            let isDragging = false;
            let dragClone: HTMLElement | null = null;

            const onMouseMove = (moveEvent: MouseEvent) => {
                const deltaX = moveEvent.clientX - startX;
                const deltaY = moveEvent.clientY - startY;

                if (!isDragging) {
                    if (Math.abs(deltaX) < Constants.SIZE_DRAG_THRESHOLD &&
                        Math.abs(deltaY) < Constants.SIZE_DRAG_THRESHOLD) return;
                    isDragging = true;

                    dragClone = chipElement.cloneNode(true) as HTMLElement;
                    dragClone.classList.add("b3-chip--dragclone");

                    Object.assign(dragClone.style, {
                        position: "fixed",
                        left: `${moveEvent.clientX - offsetX}px`,
                        top: `${moveEvent.clientY - offsetY}px`,
                        width: `${initialRect.width}px`,
                        height: `${initialRect.height}px`,
                        margin: "0",
                        zIndex: "9999",
                        pointerEvents: "none",
                        transition: "none",
                        opacity: "0.8",
                        boxShadow: "0 4px 12px rgba(0,0,0,0.15)"
                    });

                    document.body.appendChild(dragClone);
                    chipElement.classList.add("b3-chip--dragging");
                    document.body.style.cursor = "grabbing";
                    event.preventDefault();
                }

                if (isDragging && dragClone) {
                    dragClone.style.left = `${moveEvent.clientX - offsetX}px`;
                    dragClone.style.top = `${moveEvent.clientY - offsetY}px`;

                    const pointTarget = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
                    const targetChip = pointTarget?.closest(".b3-chip") as HTMLElement;

                    if (targetChip && targetChip !== chipElement && this.tagsElement.contains(targetChip)) {
                        const rect = targetChip.getBoundingClientRect();
                        if (moveEvent.clientX > rect.left + rect.width / 2) {
                            targetChip.after(chipElement);
                        } else {
                            targetChip.before(chipElement);
                        }
                    }
                }
            };

            const cancel = () => {
                this.cancelTagDrag = undefined;
                document.removeEventListener("mousemove", onMouseMove);
                document.removeEventListener("mouseup", onMouseUp);
                window.removeEventListener("blur", cancel);
                window.removeEventListener("keydown", escape, true);
                if (isDragging) {
                    this.dragOccurred = true;
                    document.body.style.cursor = "";
                    dragClone?.remove();
                    chipElement.classList.remove("b3-chip--dragging");
                    if (sibling?.isConnected) sibling.before(chipElement);
                }
            };
            const escape = (key: KeyboardEvent) => {
                if (key.key !== "Escape") return;
                key.preventDefault();
                key.stopPropagation();
                cancel();
            };
            const onMouseUp = (upEvent: MouseEvent) => {
                const tags = this.getTags();
                cancel();
                if (isDragging && this.tagsElement.contains(upEvent.target as Node)) void this.saveTags(protyle, tags);
            };
            this.cancelTagDrag = cancel;
            document.addEventListener("mousemove", onMouseMove);
            document.addEventListener("mouseup", onMouseUp);
            window.addEventListener("blur", cancel);
            window.addEventListener("keydown", escape, true);
        });
    }

    private async saveTags(protyle: IProtyle, tags: string[], focus?: number, status?: Element) {
        const id = protyle.block.rootID;
        if (this.savingTags || protyle.disabled || !this.element.isConnected || id !== this.element.dataset.nodeId) return false;
        const before = this.ial.tags || "";
        const value = tags.join(",");
        if (value === before) return true;
        this.savingTags = true;
        this.tagsElement.setAttribute("aria-busy", "true");
        const focused = document.activeElement;
        if (this.tagError) hideMessage(this.tagError);
        try {
            const result = await fetchSyncPost("/api/attr/setBlockAttrs", {id, attrs: {tags: value}}, undefined, true);
            if (result.code) throw new Error(result.msg);
            if (id !== protyle.block.rootID || !this.element.isConnected) return false;
            if ((this.ial.tags || "") === before) {
                if (value) this.ial.tags = value;
                else delete this.ial.tags;
                this.render(this.ial, id);
            }
            if (focus !== undefined && (document.activeElement === focused || document.activeElement === document.body)) {
                (this.tagsElement.querySelectorAll<HTMLElement>(".b3-chip")[focus] || this.actionElements[0] as HTMLElement).focus();
            }
            return true;
        } catch {
            const message = window.scribli.languages.docTagSaveFailed;
            if (status?.isConnected) status.textContent = message;
            else this.tagError = showMessage(message, 4000, "error");
            return false;
        } finally {
            this.savingTags = false;
            this.tagsElement.removeAttribute("aria-busy");
        }
    }

    public render(ial: Record<string, string>, rootId: string) {
        this.cancelTagDrag?.();
        this.cancelPosition?.();
        const img = ial["title-img"];
        const icon = ial.icon;
        const tags = ial.tags;
        this.ial = ial;
        this.element.setAttribute("data-node-id", rootId);
        if (tags) {
            let html = "";
            Array.from(new Set(tags.split(",").map(item => item.trim()))).forEach((item) => {
                if (!item.replace(/ /g, "")) {
                    return;
                }
                html += `<div class="b3-chip b3-chip--middle b3-chip--pointer" role="button" tabindex="0" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete" data-type="open-search">${escapeHtml(item)}<svg class="b3-chip__close" role="button" tabindex="0" aria-label="${window.scribli.languages.remove} ${escapeAttr(escapeHtml(item))}" data-type="remove-tag"><use xlink:href="#iconClose"></use></svg></div>`;
            });
            this.tagsElement.innerHTML = `${html}
<div class="protyle-background__action fn__flex-center">
    <button class="b3-button b3-button--cancel" style="margin-bottom: 8px" data-menu="true" data-type="tag"><svg><use xlink:href="#iconAdd"></use></svg>${window.scribli.languages.addTag}</button>
</div>`;
            this.tagsElement.classList.remove("fn__none");
            this.actionElements[0].classList.add("fn__none");
        } else {
            this.tagsElement.innerHTML = "";
            this.tagsElement.classList.add("fn__none");
            this.actionElements[0].classList.remove("fn__none");
        }

        if (icon) {
            this.iconElement.classList.remove("fn__none");
            this.iconElement.innerHTML = unicode2Emoji(icon);
            this.actionElements[1].classList.add("fn__none");
        } else {
            this.actionElements[1].classList.remove("fn__none");
            this.iconElement.classList.add("fn__none");
        }

        if (img) {
            this.imgElement.setAttribute("style", Lute.UnEscapeHTMLStr(img));
            if (img.indexOf("url(") > -1) {
                const position = this.imgElement.style.backgroundPosition || this.imgElement.style.objectPosition;
                const url = this.imgElement.style.backgroundImage?.replace(/^url\(["']?/, "").replace(/["']?\)$/, "");
                this.imgElement.removeAttribute("style");
                this.imgElement.setAttribute("src", url);
                this.imgElement.style.objectPosition = position;
                this.element.querySelector('[data-type="position"]').classList.remove("fn__none");
            } else {
                this.imgElement.setAttribute("src", this.transparentData);
                this.element.querySelector('[data-type="position"]').classList.add("fn__none");
            }
            this.actionElements[2].classList.add("fn__none");
            this.imgElement.parentElement.classList.remove("fn__none");
            this.iconElement.style.marginTop = "";
        } else {
            this.imgElement.parentElement.classList.add("fn__none");
            this.actionElements[2].classList.remove("fn__none");
            this.iconElement.style.marginTop = "8px";
        }

        if (img || icon) {
            this.iconElement.parentElement.style.marginTop = "";
        } else {
            this.iconElement.parentElement.style.marginTop = "8px";
        }
    }

    private openTag(protyle: IProtyle, target: HTMLElement) {
        window.scribli.menus.menu.remove();
        const id = protyle.block.rootID;
        const lang = window.scribli.languages;
        const listID = `tags-${Lute.NewNodeID()}`;
        const menu = new Menu("doc-tags");
        menu.addItem({
            iconHTML: "",
            type: "empty",
            label: `<div class="fn__flex-column b3-menu__filter">
    <input class="b3-text-field fn__flex-shrink" aria-label="${lang.addTag}" placeholder="${lang.tag}" role="combobox" aria-controls="${listID}" aria-expanded="false"/>
    <div role="status" style="white-space:normal"></div>
    <div class="fn__hr"></div>
    <div id="${listID}" role="listbox" aria-multiselectable="true" class="b3-list fn__flex-1 b3-list--background" style="overflow:auto;max-height:42vh"></div>
</div>`,
            bind: (element) => {
                const listElement = element.querySelector(".b3-list--background");
                const inputElement = element.querySelector("input");
                const status = element.querySelector('[role="status"]');
                let failed = false;
                const current = () => inputElement.isConnected && id === protyle.block.rootID;
                const search = () => {
                    failed = false;
                    status.textContent = lang.loading;
                    inputElement.removeAttribute("aria-activedescendant");
                    inputElement.setAttribute("aria-expanded", "false");
                    genTagList(listElement, inputElement.value.trim(), error => {
                        if (!current()) return;
                        failed = error;
                        status.textContent = error ? lang.tagLookupFailed : listElement.childElementCount ? "" : lang.emptyContent;
                        const tags = this.getTags();
                        listElement.querySelectorAll<HTMLElement>(".b3-list-item").forEach((row, index) => {
                            const label = (row.querySelector("mark") && row.dataset.type === "new" ?
                                row.querySelector("mark") : row).textContent.trim();
                            row.dataset.tag = label;
                            row.id = `${listID}-${index}`;
                            row.classList.add("b3-list-item--narrow");
                            row.setAttribute("role", "option");
                            row.setAttribute("aria-selected", String(tags.includes(label)));
                            if (tags.includes(label)) row.insertAdjacentHTML("beforeend", '<svg class="b3-menu__checked"><use xlink:href="#iconSelect"></use></svg>');
                            if (row.classList.contains("b3-list-item--focus")) inputElement.setAttribute("aria-activedescendant", row.id);
                        });
                        inputElement.setAttribute("aria-expanded", String(!!listElement.childElementCount));
                        window.scribli.menus.menu.resetPosition();
                    });
                };
                const toggle = async (tag: string) => {
                    if (!tag || !current() || protyle.disabled || this.savingTags || listElement.hasAttribute("aria-busy")) return;
                    if (tag.includes(",")) {
                        status.textContent = lang.docTagComma;
                        return;
                    }
                    const tags = this.getTags();
                    const next = tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag];
                    inputElement.readOnly = true;
                    status.textContent = lang.loading;
                    const saved = await this.saveTags(protyle, next, undefined, status);
                    if (!current()) return;
                    inputElement.readOnly = false;
                    inputElement.focus();
                    if (!saved) return;
                    inputElement.value = "";
                    search();
                };
                inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
                    event.stopPropagation();
                    if (event.isComposing) return;
                    if (event.key === "Enter") {
                        event.preventDefault();
                        const row = listElement.querySelector<HTMLElement>(".b3-list-item--focus");
                        if (!event.repeat) void toggle(row?.dataset.tag || inputElement.value.trim());
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        dismissTagList(listElement);
                        window.scribli.menus.menu.remove();
                        this.element.querySelector<HTMLElement>('[data-type="tag"]:not(.fn__none)')?.focus();
                    } else if (event.key === "ArrowDown" && failed) {
                        event.preventDefault();
                        search();
                    } else if (!inputElement.readOnly) {
                        const row = upDownHint(listElement, event);
                        if (row) inputElement.setAttribute("aria-activedescendant", row.id);
                    }
                });
                inputElement.addEventListener("input", (event: InputEvent) => {
                    event.stopPropagation();
                    if (!event.isComposing) search();
                });
                inputElement.addEventListener("compositionend", search);
                listElement.addEventListener("click", (event) => {
                    event.stopPropagation();
                    void toggle((event.target as HTMLElement).closest<HTMLElement>("[data-tag]")?.dataset.tag);
                });
                search();
            }
        });
        const itemsElement = menu.element.querySelector(".b3-menu__items");
        itemsElement.setAttribute("style", "overflow: initial;width:min(320px, 88vw)");
        const rect = target.getBoundingClientRect();
        menu.open({x: rect.left, y: rect.top + rect.height});
        menu.element.querySelector("input").focus();
    }

    private getTags() {
        return Array.from(this.tagsElement.querySelectorAll(".b3-chip"), chip => chip.textContent.trim());
    }
}
