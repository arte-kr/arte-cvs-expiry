// 웹 푸시 알림 등록(3단계). 알림 주소(구독)를 cvs_push_subscriptions에 저장해 서버가 그 기기로 보낸다.
// 알림 주소는 만료·교체될 수 있어(서버는 보낼 때 410이 오면 지운다) 한 번 저장으로 끝내지 않는다: 알림이 허용된 기기는 앱을 열 때·다시 볼 때마다
// syncPushSubscription()이 서버 등록을 맞춘다. 처음 허용만 사용자가 [이 기기로 알림 받기]를 눌러야 한다(브라우저 규칙).
// shell.js의 알림창이 pushEnableRowHtml()로 상태 줄을 보여주고, 버튼 클릭은 shell.js의 위임 클릭 처리에서 enablePushNotifications()를 부른다.
// 공개 열쇠라 화면 코드에 그대로 둬도 된다(비밀 열쇠는 서버 쪽에만, Supabase Edge Function Secrets).
var PUSH_VAPID_PUBLIC_KEY = "BGIeO7o_pQn_KyFYc4vpzV9cx45zY6DSPO7UzC6m4JFpYwjso_bvah-0Rwjh4Ahq5MKkX40mYeJqoNXmmIVpn4A";
var PUSH_TABLE = "/rest/v1/cvs_push_subscriptions";
var pushState = { on: false, error: "" }; // 마지막 등록 확인 결과
var pushSyncing = null; // 확인이 진행 중이면 그 Promise (동시에 두 번 등록하지 않게)

function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function urlBase64ToUint8Array(base64String) {
  var padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  var base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  var rawData = atob(base64);
  return Uint8Array.from(
    [...rawData].map(function (c) {
      return c.charCodeAt(0);
    })
  );
}

// 알림창에 보여줄 상태 줄(미지원 브라우저는 아무것도 안 보여준다)
function pushEnableRowHtml() {
  if (!pushSupported()) {
    return "";
  }
  var inner;
  if (Notification.permission === "denied") {
    inner = '<p class="shell-alert-note">이 기기 알림: 차단됨. 기기(브라우저) 설정에서 이 사이트의 알림을 허용한 뒤 앱을 다시 열어 주세요.</p>';
  } else if (Notification.permission !== "granted") {
    inner = '<button type="button" class="btn-small" data-push-enable="1">이 기기로 알림 받기</button>';
  } else if (pushState.error) {
    var reason = pushState.error.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    inner = '<p class="shell-alert-note">이 기기 알림: 연결하지 못했습니다(' + reason + ')</p><button type="button" class="btn-small" data-push-enable="1">알림 다시 연결</button>';
  } else {
    inner = '<p class="shell-alert-note">이 기기 알림: ' + (pushState.on ? "켜짐" : "확인 중…") + "</p>";
  }
  return '<div class="shell-push-row">' + inner + "</div>";
}

// 열려 있는 알림창의 상태 줄을 최신 상태로 바꾼다(알림창이 등록 확인보다 먼저 뜰 수 있다)
function refreshPushRow() {
  var row = document.querySelector(".shell-push-row");
  if (row) {
    row.outerHTML = pushEnableRowHtml();
  }
}

// 알림이 허용된 기기의 서버 등록을 맞춘다. 성공하면 true.
// 서버에 지금 주소가 있으면 확인 시각만 갱신하고, 없으면(저장 안 됨·만료로 삭제됨) 옛 주소를 버리고 새 주소를 만들어 저장한다.
function syncPushSubscription() {
  if (!pushSupported() || Notification.permission !== "granted" || !window.cvsDb) {
    return Promise.resolve(false);
  }
  if (pushSyncing) {
    return pushSyncing;
  }
  function subscribe(reg) {
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(PUSH_VAPID_PUBLIC_KEY) });
  }
  pushSyncing = navigator.serviceWorker
    .register("sw.js")
    .then(function () {
      return navigator.serviceWorker.ready;
    })
    .then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        if (!sub) {
          return subscribe(reg);
        }
        // 서버 확인에 실패하면(오프라인 등) 여기서 오류로 끝나 기존 주소는 건드리지 않는다
        return window.cvsDb.request("GET", PUSH_TABLE + "?select=id&endpoint=eq." + encodeURIComponent(sub.endpoint)).then(function (rows) {
          return rows.length
            ? sub
            : sub.unsubscribe().then(function () {
                return subscribe(reg);
              });
        });
      });
    })
    .then(function (sub) {
      var json = sub.toJSON();
      return window.cvsDb.request(
        "POST",
        PUSH_TABLE + "?on_conflict=endpoint",
        [{ endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, last_seen_at: new Date().toISOString() }],
        // return=minimal이면 서버가 빈 응답을 주는데 boot.js의 request()가 204가 아닌 빈 응답은 그대로 JSON으로 읽으려다 오류가 났다 — representation으로 받아 피한다.
        { Prefer: "resolution=merge-duplicates,return=representation" }
      );
    })
    .then(
      function () {
        pushState = { on: true, error: "" };
      },
      function (e) {
        pushState = { on: false, error: String((e && e.message) || e) };
      }
    )
    .then(function () {
      pushSyncing = null;
      refreshPushRow();
      return pushState.on;
    });
  return pushSyncing;
}

// [이 기기로 알림 받기]·[알림 다시 연결] 버튼
function enablePushNotifications() {
  if (!pushSupported()) {
    return;
  }
  function notice(title, message) {
    // 알림창(.shell-alert-dialog)이 열려 있는 상태라, 안내창을 겹쳐 띄우면 제대로 안 보일 수 있다 — 알림창부터 닫는다.
    var dlg = document.querySelector(".shell-alert-dialog");
    if (dlg) {
      dlg.close();
    }
    if (typeof confirmDialog === "function") {
      confirmDialog({ title: title, message: message, infoOnly: true });
    }
  }
  // 클릭(사용자 동작)과 권한 요청 사이에 다른 비동기 작업이 끼면 일부 브라우저(안드로이드 크롬 등)가
  // 허용 창을 아예 안 띄우고 조용히 넘어갈 수 있어, 권한 요청을 클릭 직후 가장 먼저 부른다.
  Notification.requestPermission().then(function (perm) {
    if (perm !== "granted") {
      notice("알림 권한이 필요합니다", "방금 뜬 허용 창에서 허용을 눌러야 알림을 받을 수 있습니다. 다시 시도해 주세요.");
      return;
    }
    return syncPushSubscription().then(function (ok) {
      if (ok) {
        notice("알림을 켰습니다", "이 기기로 유통기한 알림을 받습니다.");
      } else {
        notice("알림을 켜지 못했습니다", pushState.error || "잠시 후 다시 시도해 주세요.");
      }
    });
  });
}

// 설치한 앱을 닫지 않고 계속 두는 기기(매장 태블릿)도 다시 볼 때마다 등록을 맞춘다
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible") {
    syncPushSubscription();
  }
});
