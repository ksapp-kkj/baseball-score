/**
 * 🌟 Firebaseの初期設定
 */
const firebaseConfig = {
  apiKey: "AIzaSyCyCfzG-CwRS9p0KcyVPgCiYv6wBGGsIiE",
  authDomain: "baseball-score-app-cf80d.firebaseapp.com",
  projectId: "baseball-score-app-cf80d",
  storageBucket: "baseball-score-app-cf80d.firebasestorage.app",
  messagingSenderId: "186268082523",
  appId: "1:186268082523:web:8c8e466f56ec82c3cefa7e"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();
auth.languageCode = 'ja';

db.enablePersistence()
  .catch(function(err) {
    console.warn("キャッシュの有効化に失敗しました", err);
  });

/**
 * 🌟 ローカル保存キー・定数
 */
const TEST_TEAM_KEY = 'baseball_test_team_data';
const TRIAL_TEAM_KEY = 'baseball_trial_team_data';
const TRIAL_COUNTED_GAMES_KEY = 'baseball_trial_counted_game_ids';
const MAX_TRIAL_FINISHED_GAMES = 3;

/**
 * 🌟 アプリ全体の状態管理
 */
let currentUser = null;
let currentTeamId = null;
let currentTeamAdmins = [];

// モード管理：未ログイン体験版フラグ と 開いているチームの種別（'cloud' | 'trial' | 'tutorial' | null）
let isGuestMode = false;
let currentTeamMode = null;
let isMigratingTrialData = false;

const positionOptions = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "DH"];
const lineupPositionOptions = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "DH", "EH", "ベンチ"];

let players = [];
let games = [];
let currentEditingPlayerId = null;
let currentGameForScore = null;
let tempLineup = [];
let currentAtBatColumns = 5;
let currentStatsYear = "all";

// 成績テーブルの並び替え状態（初期値は打率順・防御率順）
let battingSort = { key: "avg", dir: "desc" };
let pitchingSort = { key: "era", dir: "asc" };

// 規定値設定（チーム単位で保存：'none' | 'mult' | 'fixed'）と表示フィルタ状態
let currentRegConfig = {
    paMode: "none",
    paMult: 0,
    paFixed: 0,
    ipMode: "none",
    ipMult: 0,
    ipFixed: 0
};
let includeUnqualifiedStats = false;
let includeAssistantStats = false;

// 🌟 過去成績データ（年度別チーム戦績・年間打撃成績・年間投手成績）
let legacyStats = {
    teamRecords: {},
    batting: [],
    pitching: []
};

let currentRecordYear = "all";
let currentGameYear = "all";
let tempParticipants = [];
let tempPitchers = [];
let unsubscribeTeamSnapshot = null;

function createEmptyLegacyStats() {
    return { teamRecords: {}, batting: [], pitching: [] };
}

function normalizeLegacyStats(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyLegacyStats();
    return {
        teamRecords: (raw.teamRecords && typeof raw.teamRecords === 'object') ? JSON.parse(JSON.stringify(raw.teamRecords)) : {},
        batting: Array.isArray(raw.batting) ? JSON.parse(JSON.stringify(raw.batting)) : [],
        pitching: Array.isArray(raw.pitching) ? JSON.parse(JSON.stringify(raw.pitching)) : []
    };
}

/**
 * 🌟 共通ヘルパー関数
 */
function getCurrentUid() {
    return currentUser ? currentUser.uid : "local_user";
}

function isCurrentUserAdmin() {
    if (currentTeamMode === 'trial') return true;
    return currentTeamAdmins.includes(getCurrentUid());
}

function getTrialCountedGameIds() {
    try {
        const raw = localStorage.getItem(TRIAL_COUNTED_GAMES_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch (e) {
        return [];
    }
}

function addTrialCountedGameId(gameId) {
    const ids = getTrialCountedGameIds();
    const idStr = String(gameId);
    if (!ids.includes(idStr)) {
        ids.push(idStr);
        localStorage.setItem(TRIAL_COUNTED_GAMES_KEY, JSON.stringify(ids));
    }
}

function canFinishTrialGame(gameId) {
    if (currentTeamMode !== 'trial') return true;
    const ids = getTrialCountedGameIds();
    if (ids.includes(String(gameId))) return true;
    return ids.length < MAX_TRIAL_FINISHED_GAMES;
}

function updateTrialBanner() {
    const banner = document.getElementById('app-trial-banner');
    const textEl = document.getElementById('app-trial-status-text');
    if (!banner || !textEl) return;

    if (currentTeamMode === 'trial') {
        const used = getTrialCountedGameIds().length;
        const remaining = Math.max(0, MAX_TRIAL_FINISHED_GAMES - used);
        textEl.innerText = `🔰 体験版（端末内保存）｜成績集計：残り ${remaining} / ${MAX_TRIAL_FINISHED_GAMES} 試合`;
        banner.classList.remove('hidden');
    } else {
        banner.classList.add('hidden');
    }
}

function formatRate(num) {
    if (num === null || num < 0 || isNaN(num)) return ".000";
    if (num >= 1) return num.toFixed(3);
    return num.toFixed(3).replace(/^0\./, '.');
}

function normalizeRegulationMultiplier(val) {
    const num = parseFloat(val);
    if (isNaN(num) || num < 0) return 0;
    return Math.round(num * 100) / 100;
}

function normalizeRegulationFixed(val) {
    const num = parseInt(val, 10);
    if (isNaN(num) || num < 0) return 0;
    return num;
}

function resetRegulationState() {
    currentRegConfig = {
        paMode: "none",
        paMult: 0,
        paFixed: 0,
        ipMode: "none",
        ipMult: 0,
        ipFixed: 0
    };
}

// チームデータから規定設定を読み込む（旧フォーマットの互換性も維持）
function syncRegulationState(data) {
    if (!data) {
        resetRegulationState();
        return;
    }
    const paMult = normalizeRegulationMultiplier(data.reg_pa_mult);
    const paFixed = normalizeRegulationFixed(data.reg_pa_fixed);
    const ipMult = normalizeRegulationMultiplier(data.reg_ip_mult);
    const ipFixed = normalizeRegulationFixed(data.reg_ip_fixed);

    let paMode = data.reg_pa_mode;
    if (!['none', 'mult', 'fixed'].includes(paMode)) {
        paMode = paMult > 0 ? 'mult' : 'none';
    }
    if (paMode === 'mult' && paMult <= 0) paMode = 'none';
    if (paMode === 'fixed' && paFixed <= 0) paMode = 'none';

    let ipMode = data.reg_ip_mode;
    if (!['none', 'mult', 'fixed'].includes(ipMode)) {
        ipMode = ipMult > 0 ? 'mult' : 'none';
    }
    if (ipMode === 'mult' && ipMult <= 0) ipMode = 'none';
    if (ipMode === 'fixed' && ipFixed <= 0) ipMode = 'none';

    currentRegConfig = {
        paMode,
        paMult,
        paFixed,
        ipMode,
        ipMult,
        ipFixed
    };
}

// 規定設定と試合数から実際の規定値（小数点以下切り捨て）と表示用ラベルを算出
function calculateRegulationValues(gameCount, configOverride = null) {
    const cfg = configOverride || currentRegConfig;

    let paActive = false;
    let minPa = 0;
    let paShortLabel = "規定打席 なし";
    let paDetailLabel = "条件なし";

    if (cfg.paMode === 'mult' && cfg.paMult > 0) {
        paActive = true;
        minPa = Math.floor(gameCount * cfg.paMult + 1e-9);
        paShortLabel = `規定打席 ${minPa}打席（×${cfg.paMult}）`;
        paDetailLabel = `${minPa}打席以上（試合数 × ${cfg.paMult}・切り捨て）`;
    } else if (cfg.paMode === 'fixed' && cfg.paFixed > 0) {
        paActive = true;
        minPa = cfg.paFixed;
        paShortLabel = `規定打席 ${minPa}打席（固定）`;
        paDetailLabel = `${minPa}打席以上（直接指定）`;
    }

    let ipActive = false;
    let minIp = 0;
    let ipShortLabel = "規定投球回 なし";
    let ipDetailLabel = "条件なし";

    if (cfg.ipMode === 'mult' && cfg.ipMult > 0) {
        ipActive = true;
        minIp = Math.floor(gameCount * cfg.ipMult + 1e-9);
        ipShortLabel = `規定投球回 ${minIp}回（×${cfg.ipMult}）`;
        ipDetailLabel = `${minIp}回以上（試合数 × ${cfg.ipMult}・切り捨て）`;
    } else if (cfg.ipMode === 'fixed' && cfg.ipFixed > 0) {
        ipActive = true;
        minIp = cfg.ipFixed;
        ipShortLabel = `規定投球回 ${minIp}回（固定）`;
        ipDetailLabel = `${minIp}回以上（直接指定）`;
    }

    return {
        hasRegulation: paActive || ipActive,
        paActive,
        ipActive,
        minPa,
        minIp,
        minOuts: minIp * 3,
        paShortLabel,
        ipShortLabel,
        paDetailLabel,
        ipDetailLabel
    };
}

/**
 * 🌟 セキュリティ対策（XSS防止）
 */
function escapeHTML(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&" + "amp;")
        .replace(/</g, "&" + "lt;")
        .replace(/>/g, "&" + "gt;")
        .replace(/"/g, "&" + "quot;")
        .replace(/'/g, "&#" + "39;");
}

/**
 * 🌟 画面切り替えの仕組み
 */
function showScreen(screenId) {
    document.querySelectorAll('.app-screen').forEach(sec => {
        sec.classList.remove('active');
    });
    const target = document.getElementById(screenId);
    if (target) {
        target.classList.add('active');
    }
}

function showRegisterForm() {
    document.getElementById('login-form-container').classList.add('hidden');
    document.getElementById('register-form-container').classList.remove('hidden');
}

function showLoginForm() {
    document.getElementById('register-form-container').classList.add('hidden');
    document.getElementById('login-form-container').classList.remove('hidden');
}

function updateMyPageModeUI() {
    const titleEl = document.getElementById('mypage-title');
    const authBtn = document.getElementById('mypage-auth-btn');
    const trialBanner = document.getElementById('mypage-trial-banner');
    const accountSection = document.getElementById('mypage-account-section');

    if (isGuestMode && !currentUser) {
        if (titleEl) titleEl.innerText = "マイページ（体験版）";
        if (authBtn) {
            authBtn.innerText = "ログイン / 登録";
            authBtn.onclick = () => goToLoginFromTrial(false);
        }
        if (trialBanner) trialBanner.classList.remove('hidden');
        if (accountSection) accountSection.classList.add('hidden');
    } else {
        if (titleEl) titleEl.innerText = "マイページ";
        if (authBtn) {
            authBtn.innerText = "ログアウト";
            authBtn.onclick = logout;
        }
        if (trialBanner) trialBanner.classList.add('hidden');
        if (accountSection) accountSection.classList.remove('hidden');
    }
}

/**
 * 🌟 体験版モードの開始・ログイン画面への誘導
 */
function startTrialMode() {
    isGuestMode = true;
    currentTeamMode = null;

    // チュートリアルチームが未作成なら自動生成
    if (!localStorage.getItem(TEST_TEAM_KEY)) {
        createTestTeam(true);
    }

    updateMyPageModeUI();
    showScreen('mypage-screen');
    loadUserTeams();
}

function goToLoginFromTrial(openRegister = false) {
    closeModal();
    isGuestMode = false;
    currentTeamMode = null;
    currentTeamId = null;
    currentTeamAdmins = [];
    players = [];
    games = [];
    resetRegulationState();
    legacyStats = createEmptyLegacyStats();
    includeUnqualifiedStats = false;
    includeAssistantStats = false;
    updateTrialBanner();
    showScreen('login-screen');
    if (openRegister) {
        showRegisterForm();
    } else {
        showLoginForm();
    }
}

/**
 * 🌟 体験版の自チームをFirebaseへ移行する処理
 */
async function migrateTrialTeamIfNeeded(user) {
    if (isMigratingTrialData) return;
    const trialStr = localStorage.getItem(TRIAL_TEAM_KEY);
    if (!trialStr) return;

    isMigratingTrialData = true;
    try {
        const trialData = JSON.parse(trialStr);
        const teamName = trialData.team_name || "マイチーム";
        const shouldMigrate = confirm(
            `体験版で作成したチーム「${teamName}」のデータが見つかりました。\n` +
            `このアカウントへ移行しますか？\n` +
            `（※移行すると、4試合目以降の集計や他メンバーの招待も使えるようになります。チュートリアルチームは引き続きローカルに残ります）`
        );

        if (shouldMigrate) {
            await db.collection("teams").add({
                team_name: teamName,
                manager_name: trialData.manager_name || "",
                captain_name: trialData.captain_name || "",
                reg_pa_mode: trialData.reg_pa_mode || "none",
                reg_pa_mult: normalizeRegulationMultiplier(trialData.reg_pa_mult),
                reg_pa_fixed: normalizeRegulationFixed(trialData.reg_pa_fixed),
                reg_ip_mode: trialData.reg_ip_mode || "none",
                reg_ip_mult: normalizeRegulationMultiplier(trialData.reg_ip_mult),
                reg_ip_fixed: normalizeRegulationFixed(trialData.reg_ip_fixed),
                owner: user.uid,
                members: [user.uid],
                admins: [user.uid],
                players: trialData.players || [],
                games: trialData.games || [],
                legacyStats: normalizeLegacyStats(trialData.legacyStats)
            });
            localStorage.removeItem(TRIAL_TEAM_KEY);
            localStorage.removeItem(TRIAL_COUNTED_GAMES_KEY);
            alert(`チーム「${teamName}」のデータをアカウントに移行しました！`);
        }
    } catch (e) {
        console.error("体験版データの移行エラー:", e);
        alert("体験版データの移行中にエラーが発生しました: " + e.message);
    } finally {
        isMigratingTrialData = false;
    }
}

/**
 * 🌟 onAuthStateChanged
 */
auth.onAuthStateChanged(async (user) => {
    if (user) {
        currentUser = user;
        isGuestMode = false;
        const uDoc = await db.collection("users").doc(user.uid).get();
        if (uDoc.exists && uDoc.data().name) {
            document.getElementById('edit-username-input').value = uDoc.data().name;
        } else {
            document.getElementById('edit-username-input').value = "";
        }

        // 体験版の自チームがあれば移行を確認
        await migrateTrialTeamIfNeeded(user);

        updateMyPageModeUI();
        showScreen('mypage-screen');
        loadUserTeams();
    } else {
        if (unsubscribeTeamSnapshot) {
            unsubscribeTeamSnapshot();
            unsubscribeTeamSnapshot = null;
        }

        currentUser = null;
        currentTeamId = null;
        currentTeamAdmins = [];
        if (!isGuestMode) {
            currentTeamMode = null;
            showScreen('login-screen');
        }
    }
});

/**
 * 🌟 ログイン処理
 */
async function loginAccount() {
    const email = document.getElementById('login-email-input').value;
    const password = document.getElementById('login-password-input').value;
    if (!email || !password) return alert("メールアドレスとパスワードを入力してください");
    try {
        await auth.signInWithEmailAndPassword(email, password);
    } catch (error) {
        if (error.code === 'auth/user-not-found' || error.code === 'auth/invalid-credential' || error.code === 'auth/invalid-login-credentials') {
            alert("アカウントが見つからないか、パスワードが間違っています。\n初めての方は「新規アカウント登録」から登録してください。");
        } else {
            alert("ログインエラー: " + error.message);
        }
    }
}

/**
 * 🌟 新規登録処理
 */
async function registerAccount() {
    const email = document.getElementById('register-email-input').value;
    const password = document.getElementById('register-password-input').value;
    const userNameInput = document.getElementById('register-name-input').value;
    if (!email || !password) return alert("登録するメールアドレスとパスワードを入力してください");
    if (!userNameInput.trim()) return alert("表示名（ニックネーム）を入力してください");
    const userName = userNameInput.trim();
    try {
        const userCred = await auth.createUserWithEmailAndPassword(email, password);
        await db.collection("users").doc(userCred.user.uid).set({ email: email, name: userName }, { merge: true });
        alert("新規登録が完了しました！");
        document.getElementById('register-email-input').value = "";
        document.getElementById('register-password-input').value = "";
        document.getElementById('register-name-input').value = "";

        // チュートリアルチームが未作成の場合のみ自動生成（体験版で作成済みなら維持）
        if (!localStorage.getItem(TEST_TEAM_KEY)) {
            createTestTeam(true);
        }
    } catch (error) {
        if (error.code === 'auth/email-already-in-use') {
            alert("このメールアドレスは既に登録されています。「ログイン画面に戻る」を押してログインしてください。");
        } else {
            alert("登録エラー: " + error.message);
        }
    }
}

async function resetPassword() {
    const currentEmail = document.getElementById('login-email-input').value;
    const email = prompt("登録したメールアドレスを入力してください。\nパスワード再設定用のメールを送信します。", currentEmail);
    if (!email) return;
    try {
        await auth.sendPasswordResetEmail(email);
        alert("パスワード再設定メールを送信しました！\nメール内のリンクから新しいパスワードを設定してください。");
    } catch (e) {
        alert("エラーが発生しました。\n" + e.message);
    }
}

function logout() {
    if (confirm("ログアウトしますか？")) {
        isGuestMode = false;
        currentTeamMode = null;
        auth.signOut();
    }
}

async function deleteAccount() {
    if (!confirm("⚠️本当にアカウントを完全に削除しますか？\nこの操作は取り消せません。\n（※チームの試合データ自体は消えませんが、あなたのユーザー情報は完全に削除されます）")) return;
    try {
        const uid = currentUser.uid;
        const teamsSnapshot = await db.collection("teams").where("members", "array-contains", uid).get();
        const batch = db.batch();
        teamsSnapshot.forEach(doc => {
            batch.update(doc.ref, {
                members: firebase.firestore.FieldValue.arrayRemove(uid),
                admins: firebase.firestore.FieldValue.arrayRemove(uid)
            });
        });
        await batch.commit();
        await db.collection("users").doc(uid).delete();
        await currentUser.delete();
        alert("アカウントと関連データを完全に削除しました。ご利用ありがとうございました。");
    } catch (error) {
        if (error.code === 'auth/requires-recent-login') {
            alert("🔒 セキュリティのため、アカウントを削除するには「一度ログアウトし、再度ログイン」し直してからすぐに実行してください。");
        } else {
            alert("エラーが発生しました: " + error.message);
        }
    }
}

async function updateUserName() {
    const newName = document.getElementById('edit-username-input').value.trim();
    if (!newName) return alert("表示名を入力してください");
    try {
        await db.collection("users").doc(currentUser.uid).update({ name: newName });
        alert("表示名を更新しました！");
    } catch (e) {
        alert("更新に失敗しました: " + e.message);
    }
}

function checkAdmin() {
    if (!isCurrentUserAdmin()) {
        alert("【閲覧専用モード】\nデータの追加・編集・削除には「管理者権限」が必要です。\nチームの作成者（監督）に権限の付与を依頼してください。");
        return false;
    }
    return true;
}

/**
 * 🌟 マイページ（チーム管理）
 */
async function loadUserTeams() {
    const listEl = document.getElementById('user-team-list');
    listEl.innerHTML = '<p class="empty-message">読み込み中...</p>';
    try {
        let html = '';
        let hasMainTeam = false;

        // 1. ログイン中ならFirebaseのチームを展開
        if (!isGuestMode && currentUser) {
            const snapshot = await db.collection("teams").where("members", "array-contains", currentUser.uid).get();
            if (!snapshot.empty) {
                hasMainTeam = true;
                snapshot.forEach(doc => {
                    const data = doc.data();
                    const admins = data.admins || [];
                    const ownerUid = data.owner || admins[0];
                    const isGM = (currentUser.uid === ownerUid);
                    const isAdmin = admins.includes(currentUser.uid);
                    let badge = '';
                    if (isGM) { badge = '<span class="admin-badge bg-danger">GM</span>'; }
                    else if (isAdmin) { badge = '<span class="admin-badge admin-badge-orange">管理者</span>'; }
                    const safeTeamName = escapeHTML(data.team_name);
                    html += `
                        <div class="team-item-wrapper">
                            <button class="team-select-btn team-select-btn-flex" onclick="selectTeam('${doc.id}', '${safeTeamName}')">${safeTeamName} ${badge}</button>
                            <button class="btn-small-action bg-gray btn-leave" onclick="leaveTeam('${doc.id}', '${safeTeamName}')">退出</button>
                        </div>
                    `;
                });
            }
        }

        // 2. 体験版モード（未ログイン）かつローカル自チームがあれば表示
        const trialDataStr = localStorage.getItem(TRIAL_TEAM_KEY);
        const createTeamBtn = document.getElementById('btn-create-team');
        if (isGuestMode && !currentUser) {
            if (trialDataStr) {
                hasMainTeam = true;
                const trialData = JSON.parse(trialDataStr);
                const safeTeamName = escapeHTML(trialData.team_name);
                const usedCount = getTrialCountedGameIds().length;
                const badge = `<span class="admin-badge bg-blue">体験版 (${usedCount}/${MAX_TRIAL_FINISHED_GAMES}試合)</span>`;
                html += `
                    <div class="team-item-wrapper">
                        <button class="team-select-btn team-select-btn-flex team-select-btn-trial" onclick="selectTrialTeam()">${safeTeamName} ${badge}</button>
                        <button class="btn-small-action bg-danger btn-leave" onclick="deleteTrialTeam()">削除</button>
                    </div>
                `;
            }
            if (createTeamBtn) {
                createTeamBtn.innerText = trialDataStr
                    ? "＋ 新しいチームを作成する（体験版は1チームまで）"
                    : "＋ 自チームを作成する（体験版・1チームまで）";
            }
        } else {
            if (createTeamBtn) {
                createTeamBtn.innerText = "＋ 新しいチームを作成する";
            }
        }

        // 3. ローカルのチュートリアルチーム（テスト）が存在するか確認し、あればリストの下方に追加
        const localDataStr = localStorage.getItem(TEST_TEAM_KEY);
        const testTeamBtn = document.getElementById('btn-create-test-team');

        if (localDataStr) {
            const localData = JSON.parse(localDataStr);
            const safeTeamName = escapeHTML(localData.team_name);
            const badge = '<span class="admin-badge bg-danger">お試し版</span>';
            const dividerClass = hasMainTeam ? 'test-team-divider' : '';
            html += `
                <div class="team-item-wrapper ${dividerClass}">
                    <button class="team-select-btn team-select-btn-flex team-select-btn-test" onclick="selectLocalTestTeam()">${safeTeamName} ${badge}</button>
                    <button class="btn-small-action bg-danger btn-leave" onclick="deleteLocalTestTeam()">削除</button>
                </div>
            `;
            if (testTeamBtn) testTeamBtn.classList.add('hidden');
        } else {
            if (testTeamBtn) testTeamBtn.classList.remove('hidden');
        }

        if (html === '') {
            listEl.innerHTML = '<p class="empty-message">所属しているチームがありません。<br>「新しいチームを作成する」か、「招待ID」を入力してください。</p>';
        } else {
            listEl.innerHTML = html;
        }
    } catch (e) {
        listEl.innerHTML = '<p class="empty-message text-danger">読み込みエラーが発生しました。</p>';
        console.error(e);
    }
}

async function leaveTeam(teamId, teamName) {
    if (!confirm(`本当に「${teamName}」から退出しますか？\n退出すると、再度招待IDを入力しない限りこのチームには戻れません。`)) return;
    try {
        const docRef = db.collection("teams").doc(teamId);
        const docSnap = await docRef.get();
        if (docSnap.exists) {
            const data = docSnap.data();
            const admins = data.admins || [];
            const ownerUid = data.owner || admins[0];
            if (currentUser.uid === ownerUid) return alert("【退出できません】\nあなたはチームの「GM」です。\nGMが退出することはできません。");
            await docRef.update({
                members: firebase.firestore.FieldValue.arrayRemove(currentUser.uid),
                admins: firebase.firestore.FieldValue.arrayRemove(currentUser.uid)
            });
            alert("チームから退出しました。");
            if (currentTeamId === teamId) backToMyPage();
            else loadUserTeams();
        }
    } catch (e) {
        alert("退出処理中にエラーが発生しました。: " + e.message);
        console.error(e);
    }
}

function showCreateTeamModal() {
    if (isGuestMode && !currentUser && localStorage.getItem(TRIAL_TEAM_KEY)) {
        if (confirm("体験版では自チームは1チームまで作成できます。\n複数チームの作成やクラウド保存・共有を行うには無料アカウント登録が必要です。\n\n登録画面へ進みますか？")) {
            goToLoginFromTrial(true);
        }
        return;
    }

    const title = (isGuestMode && !currentUser) ? "自チームを作成（体験版）" : "新しいチームを作成";
    const noteHtml = (isGuestMode && !currentUser)
        ? `<p class="help-text">※この端末に一時保存されます。あとからアカウント登録するとそのまま引き継げます。</p>`
        : "";

    document.getElementById('modal-title').innerText = title;
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            ${noteHtml}
            <input type="text" id="new-team-name" class="large-select w-100" placeholder="チーム名を入力">
            <div class="modal-btns mt-20">
                <button class="btn-save" onclick="createNewTeam()">作成する</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

async function createNewTeam() {
    const teamName = document.getElementById('new-team-name').value.trim();
    if (!teamName) return alert("チーム名を入力してください");

    // 体験版モード（未ログイン）の場合はローカルに保存
    if (isGuestMode && !currentUser) {
        if (localStorage.getItem(TRIAL_TEAM_KEY)) {
            return alert("体験版で作成できる自チームは1チームまでです。");
        }
        const trialTeamData = {
            team_name: teamName,
            manager_name: "",
            captain_name: "",
            reg_pa_mode: "none",
            reg_pa_mult: 0,
            reg_pa_fixed: 0,
            reg_ip_mode: "none",
            reg_ip_mult: 0,
            reg_ip_fixed: 0,
            owner: "local_user",
            members: ["local_user"],
            admins: ["local_user"],
            players: [],
            games: [],
            legacyStats: createEmptyLegacyStats()
        };
        localStorage.setItem(TRIAL_TEAM_KEY, JSON.stringify(trialTeamData));
        closeModal();
        loadUserTeams();
        return;
    }

    try {
        await db.collection("teams").add({
            team_name: teamName, manager_name: "", captain_name: "",
            reg_pa_mode: "none", reg_pa_mult: 0, reg_pa_fixed: 0,
            reg_ip_mode: "none", reg_ip_mult: 0, reg_ip_fixed: 0,
            owner: currentUser.uid, members: [currentUser.uid], admins: [currentUser.uid],
            players: [], games: [], legacyStats: createEmptyLegacyStats()
        });
        closeModal();
        loadUserTeams();
    } catch (e) {
        alert("作成エラー: " + e.message);
    }
}

async function joinTeam() {
    const teamIdInput = document.getElementById('join-team-id');
    const teamId = teamIdInput.value.trim();
    if (!teamId) return alert("招待IDを入力してください");
    try {
        const docRef = db.collection("teams").doc(teamId);
        const doc = await docRef.get();
        if (!doc.exists) return alert("入力されたIDのチームが見つかりません。IDが間違っていないか確認してください。");
        await docRef.update({ members: firebase.firestore.FieldValue.arrayUnion(currentUser.uid) });
        alert("チームに参加しました！");
        teamIdInput.value = "";
        loadUserTeams();
    } catch (error) {
        alert("参加処理中にエラーが発生しました。");
        console.error(error);
    }
}

function copyTeamId() {
    if (!currentTeamId || currentTeamMode !== 'cloud') return;
    navigator.clipboard.writeText(currentTeamId).then(() => {
        alert("招待ID「" + currentTeamId + "」をコピーしました！\nLINE等でメンバーに共有して、チームに参加してもらってください。");
    }).catch(() => {
        alert("コピーに失敗しました。このIDを手動でコピーしてください: " + currentTeamId);
    });
}

// 通常のチーム（Firebase）を選択した時の処理
async function selectTeam(teamId, teamName) {
    currentTeamMode = 'cloud';
    currentTeamId = teamId;
    includeUnqualifiedStats = false;
    includeAssistantStats = false;
    document.getElementById('current-team-display').innerText = teamName;
    const idDisplay = document.getElementById('team-id-display');
    if (idDisplay) {
        idDisplay.innerHTML = `<span class="team-id-text">${teamId}</span><br><span class="team-id-subtext">(タップでコピー)</span>`;
    }

    const roleSimulator = document.getElementById('local-role-simulator');
    if (roleSimulator) roleSimulator.classList.add('hidden');

    const inviteCard = document.getElementById('invite-id-card');
    if (inviteCard) inviteCard.classList.remove('hidden');

    updateTrialBanner();

    if (unsubscribeTeamSnapshot) {
        unsubscribeTeamSnapshot();
    }

    unsubscribeTeamSnapshot = db.collection("teams").doc(teamId).onSnapshot((doc) => {
        if (doc.exists) {
            const data = doc.data();
            currentTeamAdmins = data.admins || [];
            const appScreen = document.getElementById('main-app-screen');
            const modalOverlay = document.getElementById('modal-overlay');
            const manageBtn = document.getElementById('manage-members-btn');

            if (currentTeamAdmins.includes(currentUser.uid)) {
                appScreen.classList.remove('viewer-mode');
                modalOverlay.classList.remove('viewer-mode');
                if (manageBtn) manageBtn.classList.remove('hidden');
            } else {
                appScreen.classList.add('viewer-mode');
                modalOverlay.classList.add('viewer-mode');
                if (manageBtn) manageBtn.classList.add('hidden');
            }

            players = data.players || [];
            games = data.games || [];
            const teamNameEl = document.getElementById('team-name-input');
            const managerEl = document.getElementById('manager-name-input');
            const captainEl = document.getElementById('captain-name-input');
            if (teamNameEl) {
                teamNameEl.value = data.team_name || teamName;
                teamNameEl.defaultValue = teamNameEl.value;
            }
            if (managerEl) {
                managerEl.value = data.manager_name || "";
                managerEl.defaultValue = managerEl.value;
            }
            if (captainEl) {
                captainEl.value = data.captain_name || "";
                captainEl.defaultValue = captainEl.value;
            }
            syncRegulationState(data);
            legacyStats = normalizeLegacyStats(data.legacyStats);

            if (currentGameForScore) {
                const updatedGame = games.find(g => g.id === currentGameForScore.id);
                if (updatedGame) {
                    currentGameForScore = updatedGame;
                }
            }

            renderPlayerList();
            renderGameList();
            updateTeamRecord();
            renderStatsPage();
            showScreen('main-app-screen');
        }
    }, (error) => {
        console.error("リアルタイム同期エラー:", error);
        alert("最新データの取得に失敗しました。");
    });
}

// 体験版の自チーム（ローカル）を開く処理
function selectTrialTeam() {
    currentTeamMode = 'trial';
    currentTeamId = 'local-trial-team';
    includeUnqualifiedStats = false;
    includeAssistantStats = false;
    const localUid = getCurrentUid();

    const trialDataStr = localStorage.getItem(TRIAL_TEAM_KEY);
    if (!trialDataStr) return;
    const data = JSON.parse(trialDataStr);

    currentTeamAdmins = [localUid];

    document.getElementById('current-team-display').innerText = data.team_name;

    const appScreen = document.getElementById('main-app-screen');
    const modalOverlay = document.getElementById('modal-overlay');
    const manageBtn = document.getElementById('manage-members-btn');
    const roleSimulator = document.getElementById('local-role-simulator');
    const inviteCard = document.getElementById('invite-id-card');

    appScreen.classList.remove('viewer-mode');
    modalOverlay.classList.remove('viewer-mode');
    if (manageBtn) manageBtn.classList.add('hidden');
    if (roleSimulator) roleSimulator.classList.add('hidden');
    if (inviteCard) inviteCard.classList.add('hidden');

    updateTrialBanner();

    players = data.players || [];
    games = data.games || [];
    const teamNameEl = document.getElementById('team-name-input');
    const managerEl = document.getElementById('manager-name-input');
    const captainEl = document.getElementById('captain-name-input');
    if (teamNameEl) {
        teamNameEl.value = data.team_name || "";
        teamNameEl.defaultValue = teamNameEl.value;
    }
    if (managerEl) {
        managerEl.value = data.manager_name || "";
        managerEl.defaultValue = managerEl.value;
    }
    if (captainEl) {
        captainEl.value = data.captain_name || "";
        captainEl.defaultValue = captainEl.value;
    }
    syncRegulationState(data);
    legacyStats = normalizeLegacyStats(data.legacyStats);

    if (currentGameForScore) {
        const updatedGame = games.find(g => g.id === currentGameForScore.id);
        if (updatedGame) {
            currentGameForScore = updatedGame;
        }
    }

    renderPlayerList();
    renderGameList();
    updateTeamRecord();
    renderStatsPage();
    showScreen('main-app-screen');
}

function deleteTrialTeam() {
    if (!confirm("体験版の自チームを削除しますか？\n（選手情報・試合・成績データがすべて消去されます。※終了済み試合数のカウントは保持されます）")) return;
    localStorage.removeItem(TRIAL_TEAM_KEY);
    loadUserTeams();
}

function backToMyPage() {
    currentTeamMode = null;
    if (unsubscribeTeamSnapshot) {
        unsubscribeTeamSnapshot();
        unsubscribeTeamSnapshot = null;
    }

    currentTeamId = null;
    currentTeamAdmins = [];
    players = [];
    games = [];
    resetRegulationState();
    legacyStats = createEmptyLegacyStats();
    includeUnqualifiedStats = false;
    includeAssistantStats = false;
    updateTrialBanner();
    updateMyPageModeUI();
    showScreen('mypage-screen');
    loadUserTeams();
}

/**
 * 🌟 メンバー・権限管理機能
 */
async function showMemberManagementModal() {
    if (!currentTeamId || currentTeamMode !== 'cloud') return;
    document.getElementById('modal-title').innerText = "メンバー情報取得中...";
    document.getElementById('modal-overlay').style.display = 'flex';
    try {
        const doc = await db.collection("teams").doc(currentTeamId).get();
        const teamData = doc.data();
        const members = teamData.members || [];
        const admins = teamData.admins || [];
        const ownerUid = teamData.owner || admins[0];
        const iAmGM = (currentUser.uid === ownerUid);
        let memberListHtml = '';
        for (let uid of members) {
            let displayName = "未設定";
            try {
                const uDoc = await db.collection("users").doc(uid).get();
                if (uDoc.exists) {
                    const d = uDoc.data();
                    displayName = (d.name && d.name !== "") ? d.name : "未設定";
                }
            } catch (e) {}
            const isThisUserGM = (uid === ownerUid);
            const isAdmin = admins.includes(uid);
            const nameClass = displayName === "未設定" ? "text-unregistered" : "";
            let actionHtml = '';
            let badgeHtml = '';

            if (isThisUserGM) badgeHtml = '<span class="admin-badge bg-danger badge-gm">GM</span>';
            else if (isAdmin) badgeHtml = '<span class="admin-badge admin-badge-orange">管理者</span>';
            else badgeHtml = '<span class="viewer-badge">閲覧のみ</span>';

            if (isThisUserGM) {
                actionHtml = `<span class="admin-note">※最高権限</span>`;
            } else {
                if (isAdmin) actionHtml += `<button class="btn-small-action btn-small-gray" onclick="toggleAdmin('${uid}', false)">管理者を外す</button>`;
                else actionHtml += `<button class="btn-small-action btn-small-blue" onclick="toggleAdmin('${uid}', true)">管理者にする</button>`;
                if (iAmGM) actionHtml += `<button class="btn-small-action bg-danger ml-8" onclick="transferGM('${uid}', '${displayName}')">GMを譲渡</button>`;
            }
            const safeDisplayName = escapeHTML(displayName);
            memberListHtml += `
                <div class="member-list-item">
                    <div>
                        <div class="member-name-text ${nameClass}">${safeDisplayName}</div>
                        ${badgeHtml}
                    </div>
                    <div class="flex-gap-8">${actionHtml}</div>
                </div>
            `;
        }
        document.getElementById('modal-title').innerText = "チームメンバーと権限の管理";
        document.getElementById('modal-body').innerHTML = `
            <div class="edit-form">
                <p class="help-text mb-15">管理者はGMを含めて【最大5人】までです。GMは任意のメンバーに権限を譲渡できます。</p>
                <div class="member-scroll-container">${memberListHtml}</div>
                <div class="modal-btns"><button class="btn-save" onclick="closeModal()">閉じる</button></div>
            </div>
        `;
    } catch (e) {
        alert("メンバー情報の取得に失敗しました。");
        closeModal();
    }
}

async function toggleAdmin(uid, makeAdmin) {
    try {
        const docRef = db.collection("teams").doc(currentTeamId);
        if (makeAdmin) {
            const docSnap = await docRef.get();
            const currentAdmins = docSnap.data().admins || [];
            if (currentAdmins.length >= 5) return alert("【上限エラー】\n管理者はGMを含めて最大5人までです。これ以上追加できません。");
            if (!confirm("このメンバーを管理者にしますか？")) return;
            await docRef.update({ admins: firebase.firestore.FieldValue.arrayUnion(uid) });
        } else {
            if (!confirm("このメンバーから管理者権限を外しますか？（閲覧のみになります）")) return;
            await docRef.update({ admins: firebase.firestore.FieldValue.arrayRemove(uid) });
        }
        showMemberManagementModal();
    } catch (e) {
        alert("権限の変更に失敗しました。");
        console.error(e);
    }
}

async function transferGM(uid, displayName) {
    if (!confirm(`本当に「${displayName}」さんにGM（最高権限）を譲渡しますか？\n※あなた自身は通常の管理者に戻ります。`)) return;
    try {
        const docRef = db.collection("teams").doc(currentTeamId);
        await docRef.update({ owner: uid, admins: firebase.firestore.FieldValue.arrayUnion(uid) });
        alert(`GM権限を「${displayName}」さんに移管しました。`);
        showMemberManagementModal();
    } catch (e) {
        alert("GMの譲渡に失敗しました。");
        console.error(e);
    }
}

window.onload = function() {
    setupNavigation();
    const teamFields = [
        { id: 'team-name-input', key: 'team_name' },
        { id: 'manager-name-input', key: 'manager_name' },
        { id: 'captain-name-input', key: 'captain_name' }
    ];
    teamFields.forEach(field => {
        const el = document.getElementById(field.id);
        if (el) {
            el.addEventListener('change', async (e) => {
                if (!checkAdmin()) { e.target.value = e.target.defaultValue; return; }

                const saveVal = e.target.value;

                if (currentTeamMode === 'tutorial') {
                    updateLocalTeamData(TEST_TEAM_KEY, field.key, saveVal);
                    if (field.key === 'team_name') document.getElementById('current-team-display').innerText = saveVal;
                    e.target.defaultValue = saveVal;
                    return;
                }

                if (currentTeamMode === 'trial') {
                    updateLocalTeamData(TRIAL_TEAM_KEY, field.key, saveVal);
                    if (field.key === 'team_name') document.getElementById('current-team-display').innerText = saveVal;
                    e.target.defaultValue = saveVal;
                    return;
                }

                if (currentTeamId && currentTeamMode === 'cloud') {
                    try {
                        await db.collection("teams").doc(currentTeamId).update({ [field.key]: saveVal });
                        if (field.key === 'team_name') document.getElementById('current-team-display').innerText = saveVal;
                        e.target.defaultValue = saveVal;
                    } catch (err) {
                        console.error("チーム設定の保存エラー:", err);
                        alert("設定の保存に失敗しました。");
                        e.target.value = e.target.defaultValue;
                    }
                }
            });
        }
    });
};

function setupNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    const sections = document.querySelectorAll('.content-section');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const target = item.getAttribute('data-target');
            navItems.forEach(nav => nav.classList.remove('active'));
            item.classList.add('active');
            sections.forEach(sec => { sec.classList.toggle('active', sec.id === target); });
            if (target === 'stats-page') renderStatsPage();
        });
    });
}

function getSuggestedAssistantNumber() {
    let usedNumbers = new Set();
    players.forEach(p => {
        if (p.number !== "無") usedNumbers.add(Number(p.number));
        if (p.pastNumbers) p.pastNumbers.forEach(n => usedNumbers.add(Number(n)));
    });
    for (let i = 100; i <= 999; i++) { if (!usedNumbers.has(i)) return i; }
    return 100;
}

function formatNumberInput(inputEl) {
    if (!inputEl.value) return;
    let val = inputEl.value;
    val = val.replace(/[０-９]/g, function(s) { return String.fromCharCode(s.charCodeAt(0) - 0xFEE0); });
    val = val.replace(/[^0-9]/g, '');
    inputEl.value = val;
}

function convertToKatakana(str) {
    return str.replace(/[\u3041-\u3096]/g, function(match) { return String.fromCharCode(match.charCodeAt(0) + 0x60); });
}

/**
 * 🌟 選手情報管理
 */
function showAddPlayerModal() {
    document.getElementById('modal-title').innerText = "選手登録";
    const subPosHtml = positionOptions.map(pos => `
        <label class="checkbox-item"><input type="checkbox" name="sub-pos" value="${pos}"> ${pos}</label>
    `).join('');
    const suggestedNum = getSuggestedAssistantNumber();
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <input type="text" inputmode="numeric" id="p-number" placeholder="背番号 (助っ人候補: ${suggestedNum})" oninput="formatNumberInput(this)">
            
            <div class="flex-gap-8">
                <input type="text" id="p-name-last" class="flex-1" placeholder="苗字">
                <input type="text" id="p-name-first" class="flex-1" placeholder="名前">
            </div>

            <div class="flex-gap-8">
                <input type="text" id="p-furigana-last" class="flex-1" placeholder="フリガナ(苗字)" onblur="this.value = convertToKatakana(this.value)">
                <input type="text" id="p-furigana-first" class="flex-1" placeholder="フリガナ(名前)" onblur="this.value = convertToKatakana(this.value)">
            </div>

            <select id="p-side">
                <option value="右投右打">右投右打</option>
                <option value="右投左打">右投左打</option>
                <option value="左投左打">左投左打</option>
                <option value="左投右打">左投右打</option>
            </select>
            <select id="p-main-pos">
                <option value="" disabled selected>メイン守備</option>
                ${positionOptions.map(pos => `<option value="${pos}">${pos}</option>`).join('')}
            </select>
            <p class="sub-label">サブ守備:</p>
            <div class="checkbox-grid">${subPosHtml}</div>
            <div class="modal-btns"><button class="btn-save admin-only" onclick="addPlayer()">登録する</button></div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function addPlayer() {
    if (!checkAdmin()) return;

    const lastName = document.getElementById('p-name-last').value.trim();
    const firstName = document.getElementById('p-name-first').value.trim();
    if (!lastName || !firstName) return alert("苗字と名前を両方入力してください");
    const fullName = lastName + " " + firstName;

    const furiLast = document.getElementById('p-furigana-last').value.trim();
    const furiFirst = document.getElementById('p-furigana-first').value.trim();
    let furigana = "";
    if (furiLast || furiFirst) {
        furigana = (furiLast + " " + furiFirst).trim();
        if (!/^[ァ-ヶー・\s ]+$/.test(furigana)) {
            return alert("エラー：フリガナは「全角カタカナ」のみ入力してください。");
        }
    }

    const mainPos = document.getElementById('p-main-pos').value;
    let numInput = document.getElementById('p-number').value;
    if (!mainPos) return alert("メイン守備を選択してください");

    numInput = numInput.replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/[^0-9]/g, '');
    const numberToSave = numInput === "" ? "無" : String(numInput);

    if (numberToSave !== "無") {
        const isDuplicate = players.some(p => (p.status || "現役") === "現役" && String(p.number) === numberToSave);
        if (isDuplicate) return alert(`エラー：背番号「${numberToSave}」は既に現役選手が使用中です。`);
    }

    const uniqueId = Date.now().toString() + Math.random().toString(36).substring(2, 9);

    players.push({
        id: uniqueId,
        number: numberToSave,
        pastNumbers: [],
        name: fullName,
        furigana: furigana,
        side: document.getElementById('p-side').value,
        mainPos: mainPos,
        subPos: Array.from(document.querySelectorAll('input[name="sub-pos"]:checked')).map(cb => cb.value),
        status: "現役",
        stats: { avg: ".000", hits: 0, ab: 0 }
    });

    saveAndRefreshPlayers();
    closeModal();
}

function showPlayerDetail(id) {
    const p = players.find(player => String(player.id) === String(id));
    if (!p) return;
    currentEditingPlayerId = String(id);
    const safeFurigana = escapeHTML(p.furigana);
    const furiHtml = p.furigana ? `<p class="player-furigana">${safeFurigana}</p>` : '';
    const safeName = escapeHTML(p.name);

    document.getElementById('modal-title').innerText = "選手情報";
    document.getElementById('modal-body').innerHTML = `
        <div class="view-content">
            ${furiHtml}
            <p><strong>氏名:</strong> ${safeName}</p>
            <p><strong>背番号:</strong> ${p.number}</p>
            <p><strong>投打:</strong> ${p.side}</p>
            <p><strong>メイン守備:</strong> ${p.mainPos}</p>
            <p><strong>サブ守備:</strong> ${p.subPos && p.subPos.length > 0 ? p.subPos.join(', ') : "なし"}</p>
            <div class="modal-btns">
                <button class="btn-edit-mode admin-only" onclick="showEditForm('${id}')">編集・ステータス変更</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function showEditForm(id) {
    const p = players.find(player => String(player.id) === String(id));
    document.getElementById('modal-title').innerText = `${p.name} の編集`;
    const subCheckboxesHtml = positionOptions.map(pos => `
        <label class="checkbox-item"><input type="checkbox" name="edit-sub-pos" value="${pos}" ${p.subPos && p.subPos.includes(pos) ? "checked" : ""}> ${pos}</label>
    `).join('');
    const suggestedNum = getSuggestedAssistantNumber();

    const nameParts = p.name.split(" ");
    const lastName = escapeHTML(nameParts[0] || "");
    const firstName = escapeHTML(nameParts.slice(1).join(" ") || "");

    const furiParts = (p.furigana || "").split(/[  ]+/);
    const furiLast = escapeHTML(furiParts[0] || "");
    const furiFirst = escapeHTML(furiParts.slice(1).join(" ") || "");

    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <label>ステータス:</label>
            <select id="edit-status">
                <option value="現役" ${(p.status || '現役') === '現役' ? 'selected' : ''}>現役</option>
                <option value="活動休止中" ${p.status === '活動休止中' ? 'selected' : ''}>活動休止中</option>
                <option value="OB・OG" ${p.status === 'OB・OG' ? 'selected' : ''}>OB・OG</option>
            </select>

            <label>氏名:</label> 
            <div class="flex-gap-8">
                <input type="text" id="edit-name-last" class="flex-1" value="${lastName}" placeholder="苗字">
                <input type="text" id="edit-name-first" class="flex-1" value="${firstName}" placeholder="名前">
            </div>

            <label>フリガナ:</label> 
            <div class="flex-gap-8">
                <input type="text" id="edit-furigana-last" class="flex-1" value="${furiLast}" placeholder="フリガナ(苗字)" onblur="this.value = convertToKatakana(this.value)">
                <input type="text" id="edit-furigana-first" class="flex-1" value="${furiFirst}" placeholder="フリガナ(名前)" onblur="this.value = convertToKatakana(this.value)">
            </div>

            <label>背番号:</label> 
            <input type="text" inputmode="numeric" id="edit-number" value="${p.number === '無' ? '' : p.number}" placeholder="助っ人候補: ${suggestedNum}" oninput="formatNumberInput(this)">
            <label>投打:</label>
            <select id="edit-side">
                <option value="右投右打" ${p.side === '右投右打' ? 'selected' : ''}>右投右打</option>
                <option value="右投左打" ${p.side === '右投左打' ? 'selected' : ''}>右投左打</option>
                <option value="左投左打" ${p.side === '左投左打' ? 'selected' : ''}>左投左打</option>
                <option value="左投右打" ${p.side === '左投右打' ? 'selected' : ''}>左投右打</option>
            </select>
            <label>メイン守備:</label>
            <select id="edit-main-pos">${positionOptions.map(pos => `<option value="${pos}" ${p.mainPos === pos ? 'selected' : ''}>${pos}</option>`).join('')}</select>
            <label>サブ守備:</label>
            <div class="checkbox-grid">${subCheckboxesHtml}</div>
            
            <div class="modal-btns mt-10">
                <button class="btn-save admin-only" onclick="updatePlayer()">保存する</button>
            </div>

            <hr class="modal-hr modal-hr-lg">
            <div class="text-center">
                <p class="help-text delete-warning-title">⚠️ 削除の前にご確認ください</p>
                <p class="help-text-small mb-10">名前や記録を一切残したくない場合のみ使用してください。通常はステータス「OB・OG」への変更を推奨しています。</p>
                <button class="btn-delete w-100 p-10 admin-only" onclick="deletePlayer('${id}')">この選手を完全に削除する</button>
            </div>
        </div>
    `;
}

function updatePlayer() {
    if (!checkAdmin()) return;
    const p = players.find(player => String(player.id) === String(currentEditingPlayerId));
    if (!p) return;

    const newStatus = document.getElementById('edit-status').value;
    let numInput = document.getElementById('edit-number').value;
    numInput = numInput.replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/[^0-9]/g, '');
    const numberToSave = numInput === "" ? "無" : String(numInput);

    if (newStatus === "現役" && numberToSave !== "無") {
        const isDuplicate = players.some(player => {
            if (String(player.id) === String(currentEditingPlayerId)) return false;
            return (player.status || "現役") === "現役" && String(player.number) === numberToSave;
        });
        if (isDuplicate) return alert(`エラー：背番号「${numberToSave}」は既に他の現役選手が使用中です。`);
    }

    if (String(p.number) !== numberToSave && p.number !== "無") {
        if (!p.pastNumbers) p.pastNumbers = [];
        if (!p.pastNumbers.includes(String(p.number))) p.pastNumbers.push(String(p.number));
    }

    const lastName = document.getElementById('edit-name-last').value.trim();
    const firstName = document.getElementById('edit-name-first').value.trim();
    if (!lastName || !firstName) return alert("苗字と名前を両方入力してください");
    p.name = lastName + " " + firstName;

    const furiLast = document.getElementById('edit-furigana-last').value.trim();
    const furiFirst = document.getElementById('edit-furigana-first').value.trim();
    let furigana = "";
    if (furiLast || furiFirst) {
        furigana = (furiLast + " " + furiFirst).trim();
        if (!/^[ァ-ヶー・\s ]+$/.test(furigana)) {
            return alert("エラー：フリガナは「全角カタカナ」のみ入力してください。");
        }
    }
    p.furigana = furigana;

    p.status = newStatus;
    p.number = numberToSave;
    p.side = document.getElementById('edit-side').value;
    p.mainPos = document.getElementById('edit-main-pos').value;
    p.subPos = Array.from(document.querySelectorAll('input[name="edit-sub-pos"]:checked')).map(cb => cb.value);

    saveAndRefreshPlayers();
    closeModal();
}

function deletePlayer(id) {
    if (!checkAdmin()) return;

    if (!confirm("削除して良いですか？了解は取れていますか？\n（※通常はステータス「活動休止中」および「OB・OG」への変更を推奨しています）")) {
        return;
    }

    players = players.filter(p => String(p.id) !== String(id));
    saveAndRefreshPlayers();

    alert("削除しました。可能な限り、本人にお伝えください。");
    closeModal();
}

function renderPlayerList() {
    const container = document.getElementById('player-list-container');
    if (!container) return;

    let html = "";
    const statuses = ["現役", "活動休止中", "OB・OG"];

    statuses.forEach((status, index) => {
        const group = players.filter(p => (p.status || "現役") === status);

        if (group.length > 0) {
            const isOpen = status === "現役" ? "open" : "";

            const sortedGroup = group.sort((a, b) => {
                const numA = (a.number === "無" || a.number === "") ? Infinity : parseFloat(a.number);
                const numB = (b.number === "無" || b.number === "") ? Infinity : parseFloat(b.number);
                return numA - numB;
            });

            html += `
                <div id="player-accordion-${index}" class="accordion-card ${isOpen} mb-10">
                    <div class="game-accordion-header" onclick="togglePlayerAccordion(${index})">
                        <div class="player-status-header">
                            ${status} <span class="player-status-count">(${group.length}名)</span>
                        </div>
                    </div>
                    
                    <div class="game-accordion-body player-accordion-body">
                        <div class="table-container table-container-flat">
                            <table>
                                <thead>
                                    <tr>
                                        <th>背番号</th>
                                        <th>氏名</th>
                                        <th>投打</th>
                                        <th>守備</th>
                                    </tr>
                                </thead>
                                <tbody>
            `;

            sortedGroup.forEach(p => {
                const safeName = escapeHTML(p.name);
                html += `<tr><td>${p.number}</td><td><span class="name-link" onclick="showPlayerDetail('${p.id}')">${safeName}</span></td><td>${p.side}</td><td>${p.mainPos}</td></tr>`;
            });

            html += `
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            `;
        }
    });

    container.innerHTML = html;

    const datalist = document.getElementById('team-members-list');
    if (datalist) {
        const sortedAllPlayers = [...players].sort((a, b) => {
            const numA = (a.number === "無" || a.number === "") ? Infinity : parseFloat(a.number);
            const numB = (b.number === "無" || b.number === "") ? Infinity : parseFloat(b.number);
            return numA - numB;
        });
        datalist.innerHTML = sortedAllPlayers.map(p => {
            const safeName = escapeHTML(p.name);
            return `<option value="${safeName}"></option>`;
        }).join('');
    }
}

function togglePlayerAccordion(index) {
    const card = document.getElementById(`player-accordion-${index}`);
    if (card) {
        card.classList.toggle('open');
    }
}

/**
 * 🌟 試合管理・スコア入力機能
 */
function showAddGameModal(gameId = null) {
    const isEdit = gameId !== null;

    const activePlayerIds = players.filter(p => {
        if ((p.status || "現役") !== "現役") return false;
        if (p.number !== "無" && !isNaN(p.number) && Number(p.number) >= 100) return false;
        return true;
    }).map(p => String(p.id));

    const g = isEdit ? games.find(game => game.id === gameId) : {
        date: new Date().toISOString().split('T')[0],
        opponent: "", location: "", weather: "晴れ", side: "先攻",
        participants: activePlayerIds
    };
    tempParticipants = g.participants ? [...g.participants] : activePlayerIds;

    document.getElementById('modal-title').innerText = isEdit ? "試合情報の編集" : "新規試合登録";

    const safeOpponent = escapeHTML(g.opponent);
    const safeLocation = escapeHTML(g.location);

    const deleteSectionHtml = isEdit ? `
        <hr class="modal-hr modal-hr-lg">
        <div class="text-center">
            <p class="help-text delete-warning-title">⚠️ 試合の削除</p>
            <p class="help-text-small mb-10">入力済みの成績データもすべて消去されます。</p>
            <button class="btn-delete w-100 p-10 admin-only" onclick="deleteGame(${gameId})">この試合を完全に削除する</button>
        </div>
    ` : "";

    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <label>試合日:</label> <input type="date" id="g-date" value="${g.date}">
            <label>対戦相手:</label> <input type="text" id="g-opponent" value="${safeOpponent}" placeholder="相手チーム名">
            <label>球場:</label> <input type="text" id="g-location" value="${safeLocation}" placeholder="球場名">
            <label>天気:</label>
            <select id="g-weather">
                <option value="晴れ" ${g.weather === '晴れ' ? 'selected' : ''}>☀️ 晴れ</option>
                <option value="曇り" ${g.weather === '曇り' ? 'selected' : ''}>☁️ 曇り</option>
                <option value="雨" ${g.weather === '雨' ? 'selected' : ''}>☔ 雨</option>
            </select>
            <label>自チーム攻守:</label>
            <select id="g-side">
                <option value="先攻" ${g.side === '先攻' ? 'selected' : ''}>先攻</option>
                <option value="後攻" ${g.side === '後攻' ? 'selected' : ''}>後攻</option>
            </select>
            <label class="modal-section-label">当日の参加者:</label>
            <p class="help-text mb-10">※デフォルトで現役選手が登録されています。欠席者を「✖」で外してください。</p>
            <div class="flex-gap-8">
                <select id="g-participant-select" class="flex-1"></select>
                <button type="button" class="btn-small-action btn-small-gray admin-only" onclick="addParticipant()">追加</button>
            </div>
            <div id="g-participants-list" class="participant-list-container"></div>
            <div class="modal-btns mt-20">
                <button class="btn-save admin-only" onclick="processGame(${gameId})">${isEdit ? '変更を保存する' : '試合を作成する'}</button>
            </div>
            ${deleteSectionHtml}
        </div>
    `;
    renderParticipants();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function renderParticipants() {
    const selectEl = document.getElementById('g-participant-select');
    const listEl = document.getElementById('g-participants-list');

    const sortedPlayers = [...players].sort((a, b) => {
        const numA = (a.number === "無" || a.number === "") ? Infinity : parseFloat(a.number);
        const numB = (b.number === "無" || b.number === "") ? Infinity : parseFloat(b.number);
        return numA - numB;
    });

    let optionsHtml = `<option value="">-- 追加する選手を選択 --</option>`;
    sortedPlayers.forEach(p => {
        if (!tempParticipants.includes(String(p.id))) {
            const pStatus = (p.status === "現役" || !p.status) ? "" : ` (${p.status})`;
            const safeName = escapeHTML(p.name);
            optionsHtml += `<option value="${p.id}">[${p.number === "無" ? "無" : '#' + p.number}] ${safeName}${pStatus}</option>`;
        }
    });
    selectEl.innerHTML = optionsHtml;

    if (tempParticipants.length === 0) {
        listEl.innerHTML = '<span class="empty-participants">参加者がいません</span>';
    } else {
        listEl.innerHTML = sortedPlayers
            .filter(p => tempParticipants.includes(String(p.id)))
            .map(p => {
                const safeName = escapeHTML(p.name);
                return `<span class="participant-badge">${safeName} <span class="participant-remove admin-only" onclick="removeParticipant('${p.id}')">×</span></span>`;
            }).join('');
    }
}

function addParticipant() {
    const selectEl = document.getElementById('g-participant-select');
    const pid = selectEl.value;
    if (pid) {
        tempParticipants.push(String(pid));
        renderParticipants();
    }
}

function removeParticipant(pid) {
    tempParticipants = tempParticipants.filter(id => id !== String(pid));
    renderParticipants();
}

function processGame(gameId) {
    if (!checkAdmin()) return;
    const date = document.getElementById('g-date').value;
    const opponent = document.getElementById('g-opponent').value;
    if (!date || !opponent) return alert("日付と相手名は必須です");

    const existingGame = gameId ? games.find(x => x.id === gameId) : null;

    const gameData = {
        id: gameId || Date.now(),
        date: date, opponent: opponent,
        location: document.getElementById('g-location').value || "未定",
        weather: document.getElementById('g-weather').value,
        side: document.getElementById('g-side').value,
        participants: tempParticipants,
        score: existingGame ? existingGame.score : { us: 0, them: 0 },
        innings: existingGame ? existingGame.innings : Array(9).fill().map(() => ({ us: "", them: "" })),
        lineup: existingGame ? (existingGame.lineup || []) : [],
        pitchers: existingGame ? (existingGame.pitchers || []) : [],
        atBatViewMode: existingGame ? (existingGame.atBatViewMode || 'paper') : 'paper',
        isFinished: existingGame ? existingGame.isFinished : false
    };

    if (gameId) {
        const index = games.findIndex(g => g.id === gameId);
        games[index] = gameData;
    } else {
        games.push(gameData);
    }
    saveAndRefreshGames();
    closeModal();
}

function changeGameYear(year) {
    currentGameYear = year;
    renderGameList();
}

function renderGameList() {
    const container = document.getElementById('game-list-container');
    if (!container) return;

    const years = [...new Set(games.map(g => g.date.substring(0, 4)))].sort((a, b) => b - a);

    const optionsHtml = `<option value="all" ${currentGameYear === 'all' ? 'selected' : ''}>通算</option>` +
        years.map(y => `<option value="${y}" ${currentGameYear === String(y) ? 'selected' : ''}>${y}年</option>`).join('');

    const gSelect = document.getElementById('game-year-select');
    if (gSelect) gSelect.innerHTML = optionsHtml;

    const targetGames = games.filter(g => {
        if (currentGameYear === "all") return true;
        return g.date.substring(0, 4) === currentGameYear;
    });

    const emptyMsg = '<p class="empty-message">対象の試合がありません</p>';
    if (targetGames.length === 0) {
        container.innerHTML = emptyMsg;
        return;
    }

    const sortedGames = [...targetGames].sort((a, b) => {
        const dateDiff = new Date(b.date) - new Date(a.date);
        if (dateDiff === 0) {
            return b.id - a.id;
        }
        return dateDiff;
    });

    container.innerHTML = sortedGames.map(g => {
        const safeOpponent = escapeHTML(g.opponent);
        const safeLocation = escapeHTML(g.location);
        const resultText = g.isFinished ? (g.score.us > g.score.them ? ' (勝)' : g.score.us < g.score.them ? ' (敗)' : ' (分)') : ' (未完了)';
        const pCount = g.participants ? g.participants.length : 0;
        const gameReportBtnHtml = (currentTeamMode === 'cloud')
            ? `<button class="btn-small-action btn-small-dark w-100 p-10" onclick="showGameReportModal(${g.id})">📄 試合結果レポート出力 (PDF / 画像)</button>`
            : "";

        return `
            <div id="game-card-${g.id}" class="game-card accordion-card">
                <div class="game-accordion-header" onclick="toggleGameAccordion(${g.id})">
                    <div class="game-date-text">📅 ${g.date} (${g.side})</div>
                    <div class="game-opponent-text">vs ${safeOpponent}</div>
                </div>
                
                <div class="game-accordion-body">
                    <div class="game-detail-text">天気: ${g.weather}</div>
                    <div class="game-detail-text">場所: ${safeLocation}</div>
                    <div class="game-detail-text">参加: ${pCount}名</div>
                    <div class="game-detail-text score-text mt-10">スコア: ${g.score.us} - ${g.score.them}${resultText}</div>
                    
                    <div class="game-action-btns">
                        <button class="btn-small-action btn-small-gray w-100 p-10 admin-only" onclick="showAddGameModal(${g.id})">試合情報の編集</button>
                        <button class="btn-small-action btn-small-blue w-100 p-10" onclick="showLineupModal(${g.id})">スタメン・打順</button>
                        <button class="btn-small-action btn-small-green w-100 p-10" onclick="showScoreInputModal(${g.id})">イニングスコアボード</button>
                        <button class="btn-small-action btn-small-orange w-100 p-10" onclick="showAtBatMatrixModal(${g.id})">打撃成績</button>
                        <button class="btn-small-action btn-small-purple w-100 p-10" onclick="showPitcherModal(${g.id})">投手成績</button>
                        ${gameReportBtnHtml}
                    </div>
                    
                </div>
            </div>`;
    }).join('');
}

function toggleGameAccordion(id) {
    const card = document.getElementById(`game-card-${id}`);
    if (card) {
        card.classList.toggle('open');
    }
}

function showLineupModal(gameId) {
    if (players.length === 0) return alert("先に選手登録を行ってください。");
    currentGameForScore = games.find(game => game.id === gameId);
    tempLineup = JSON.parse(JSON.stringify(currentGameForScore.lineup || []));
    if (tempLineup.length === 0) {
        for (let i = 0; i < 9; i++) tempLineup.push({ playerId: "", position: "", results: [] });
    }
    document.getElementById('modal-title').innerText = `スタメン設定 (vs ${currentGameForScore.opponent})`;
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div id="lineup-wrapper"></div>
            <button class="btn-small-action btn-small-green mt-10 admin-only" onclick="addLineupRow()">＋ 打者を追加</button>
            <div class="modal-btns">
                <button class="btn-save admin-only" onclick="saveLineup()">スタメンを保存</button>
            </div>
        </div>
    `;
    renderLineupRows();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function renderLineupRows() {
    const wrapper = document.getElementById('lineup-wrapper');
    wrapper.innerHTML = "";

    const sortedPlayers = [...players].sort((a, b) => {
        const numA = (a.number === "無" || a.number === "") ? Infinity : parseFloat(a.number);
        const numB = (b.number === "無" || b.number === "") ? Infinity : parseFloat(b.number);
        return numA - numB;
    });

    const participantIds = currentGameForScore.participants || [];

    tempLineup.forEach((item, index) => {
        const row = document.createElement('div');
        row.className = "lineup-row";

        const removeBtnHtml = index >= 9 ? `<button class="btn-remove-row admin-only" onclick="removeLineupRow(${index})">✖</button>` : ``;

        row.innerHTML = `
            <span class="lineup-order">${index + 1}.</span>
            <select class="lineup-player-select" onchange="updateTempLineup(${index}, 'playerId', this.value)">
                <option value="">-- 選手 --</option>
                ${sortedPlayers.map(p => {
                    if (!participantIds.includes(String(p.id)) && String(p.id) !== String(item.playerId)) {
                        return '';
                    }

                    const isSelectedElsewhere = tempLineup.some((t, i) => i !== index && String(t.playerId) === String(p.id));
                    if (isSelectedElsewhere) return '';
                    const pStatus = (p.status === "現役" || !p.status) ? "" : ` (${p.status})`;
                    const safeName = escapeHTML(p.name);
                    return `<option value="${p.id}" ${String(p.id) === String(item.playerId) ? 'selected' : ''}>[${p.number === "無" ? "無" : '#' + p.number}] ${safeName}${pStatus}</option>`;
                }).join('')}
            </select>
            <select class="lineup-pos-select" onchange="updateTempLineup(${index}, 'position', this.value)">
                <option value="">位置</option>
                ${lineupPositionOptions.map(pos => {
                    if (pos !== "EH" && pos !== "ベンチ") {
                        const isPosSelectedElsewhere = tempLineup.some((t, i) => i !== index && t.position === pos);
                        if (isPosSelectedElsewhere) return '';
                    }
                    return `<option value="${pos}" ${pos === item.position ? 'selected' : ''}>${pos}</option>`;
                }).join('')}
            </select>
            ${removeBtnHtml}
        `;
        wrapper.appendChild(row);
    });
}

function updateTempLineup(index, key, value) {
    tempLineup[index][key] = value;
    if (key === 'playerId' || key === 'position') renderLineupRows();
}
function addLineupRow() {
    tempLineup.push({ playerId: "", position: "", results: [] });
    renderLineupRows();
}
function removeLineupRow(index) {
    tempLineup.splice(index, 1);
    renderLineupRows();
}

function saveLineup() {
    if (!checkAdmin()) return;
    const filteredLineup = tempLineup.filter(item => item.playerId !== "");
    filteredLineup.forEach(item => { if (!item.results) item.results = []; });
    currentGameForScore.lineup = filteredLineup;
    saveAndRefreshGames();
    closeModal();
}

function showPitcherModal(gameId) {
    currentGameForScore = games.find(g => g.id === gameId);
    if (!currentGameForScore.pitchers) currentGameForScore.pitchers = [];
    tempPitchers = JSON.parse(JSON.stringify(currentGameForScore.pitchers));
    if (tempPitchers.length === 0) tempPitchers.push({ playerId: "", innings: "", outs: "0", hits: "0", er: "0", so: "0", bb: "0" });
    document.getElementById('modal-title').innerText = `投手成績 (vs ${currentGameForScore.opponent})`;
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="pitcher-header-row mb-10">
                <p class="help-text">登板した投手の成績を入力してください。</p>
                <div id="pitcher-total-outs-badge" class="pitcher-total-badge">合計: 0回 0/3</div>
            </div>

            <div id="pitcher-wrapper"></div>
            <button class="btn-small-action btn-small-green mt-10 admin-only" onclick="addPitcherRow()">＋ 投手を登録</button>
            <div class="modal-btns">
                <button class="btn-save admin-only" onclick="savePitchers()">投手成績を保存</button>
            </div>
            
            <div class="mt-20">
                ${getScoreBannerHtml()}
            </div>
        </div>
    `;
    renderPitcherRows();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function renderPitcherRows() {
    const wrapper = document.getElementById('pitcher-wrapper');
    wrapper.innerHTML = "";

    const isAdmin = isCurrentUserAdmin();
    let totalOutsAll = 0;

    tempPitchers.forEach((item, index) => {
        const row = document.createElement('div');
        row.className = "pitcher-row mb-10";

        let currentTotalOuts = (parseInt(item.innings) || 0) * 3 + (parseInt(item.outs) || 0);
        totalOutsAll += currentTotalOuts;
        let innDisp = Math.floor(currentTotalOuts / 3);
        let outDisp = currentTotalOuts % 3;
        let displayOuts = `${innDisp}回 ${outDisp}/3`;
        if (currentTotalOuts === 0) displayOuts = "0/3";

        const createCounter = (label, key, valText, isWide = false) => {
            const wideClass = isWide ? "pitcher-val-wide" : "";
            if (!isAdmin) {
                return `
                <div class="pitcher-stat-item">
                    <span class="pitcher-stat-label">${label}</span>
                    <span class="score-value ${wideClass}">${valText}</span>
                </div>`;
            }
            return `
            <div class="pitcher-stat-item">
                <span class="pitcher-stat-label">${label}</span>
                <div class="score-counter">
                    <span class="score-value ${wideClass}">${valText}</span>
                    <div class="spinner-btns">
                        <button class="btn-spinner" onclick="adjustPitcherStat(${index}, '${key}', 1)">▲</button>
                        <button class="btn-spinner" onclick="adjustPitcherStat(${index}, '${key}', -1)">▼</button>
                    </div>
                </div>
            </div>`;
        };

        row.innerHTML = `
            <div class="flex-gap-8 mb-8">
                <select class="flex-select w-100" onchange="updatePitcher(${index}, 'playerId', this.value)" ${isAdmin ? "" : "disabled"}>
                    <option value="">-- 投手を選択 --</option>
                    ${players.map(p => {
                        const isSelected = tempPitchers.some((t, i) => i !== index && String(t.playerId) === String(p.id));
                        if (isSelected) return '';
                        const pStatus = (p.status === "現役" || !p.status) ? "" : ` (${p.status})`;
                        const safeName = escapeHTML(p.name);
                        return `<option value="${p.id}" ${String(p.id) === String(item.playerId) ? 'selected' : ''}>[${p.number === "無" ? "無" : '#' + p.number}] ${safeName}${pStatus}</option>`;
                    }).join('')}
                </select>
                ${isAdmin ? `<button class="btn-remove-row admin-only" onclick="removePitcherRow(${index})">✖</button>` : ""}
            </div>
            <div class="pitcher-grid-counter">
                ${createCounter("投球回(ｱｳﾄ)", "outs", displayOuts, true)}
                ${createCounter("被安打", "hits", item.hits || "0")}
                ${createCounter("自責点", "er", item.er || "0")}
                ${createCounter("奪三振", "so", item.so || "0")}
                ${createCounter("四死球", "bb", item.bb || "0")}
            </div>
        `;
        wrapper.appendChild(row);
    });

    const badgeEl = document.getElementById('pitcher-total-outs-badge');
    if (badgeEl) {
        let totalInnDisp = Math.floor(totalOutsAll / 3);
        let totalOutDisp = totalOutsAll % 3;
        badgeEl.innerText = `合計: ${totalInnDisp}回 ${totalOutDisp}/3`;
    }
}

function adjustPitcherStat(index, key, delta) {
    if (!checkAdmin()) return;

    if (key === 'outs') {
        let currentTotalOuts = (parseInt(tempPitchers[index].innings) || 0) * 3 + (parseInt(tempPitchers[index].outs) || 0);
        currentTotalOuts += delta;
        if (currentTotalOuts < 0) currentTotalOuts = 0;

        tempPitchers[index].innings = Math.floor(currentTotalOuts / 3).toString();
        tempPitchers[index].outs = (currentTotalOuts % 3).toString();
    } else {
        let currentVal = parseInt(tempPitchers[index][key]) || 0;
        currentVal += delta;
        if (currentVal < 0) currentVal = 0;
        tempPitchers[index][key] = currentVal.toString();
    }
    renderPitcherRows();
}

function updatePitcher(index, key, value) {
    tempPitchers[index][key] = value;
    if (key === 'playerId') renderPitcherRows();
}
function addPitcherRow() {
    tempPitchers.push({ playerId: "", innings: "", outs: "0", hits: "0", er: "0", so: "0", bb: "0" });
    renderPitcherRows();
}
function removePitcherRow(index) {
    tempPitchers.splice(index, 1);
    renderPitcherRows();
}
function savePitchers() {
    if (!checkAdmin()) return;
    const filtered = tempPitchers.filter(item => item.playerId !== "");
    currentGameForScore.pitchers = filtered;
    saveAndRefreshGames();
    closeModal();
}

function getScoreBannerHtml() {
    const g = currentGameForScore;
    if (!g) return '';
    if (!g.innings) g.innings = Array(9).fill().map(() => ({ us: "", them: "" }));

    let totalUs = g.innings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0);
    let totalThem = g.innings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0);

    const isUsBattingFirst = g.side === "先攻";

    const leftName = isUsBattingFirst ? "自チーム(先攻)" : "相手(先攻)";
    const rightName = isUsBattingFirst ? "相手(後攻)" : "自チーム(後攻)";
    const leftScore = isUsBattingFirst ? totalUs : totalThem;
    const rightScore = isUsBattingFirst ? totalThem : totalUs;

    return `
        <div class="current-score-banner">
            <div class="current-score-text">
                ${leftName} <span class="score-highlight">${leftScore} - ${rightScore}</span> ${rightName}
            </div>
            <button class="btn-jump-score" onclick="jumpToScoreBoard(${g.id})">
                スコアボードを開く
            </button>
        </div>
    `;
}

function showAtBatMatrixModal(gameId) {
    currentGameForScore = games.find(g => g.id === gameId);
    const g = currentGameForScore;
    if (!g.lineup || g.lineup.length === 0) return alert("先に「試合情報」タブからスタメン・打順を設定してください。");
    if (!g.atBatViewMode) g.atBatViewMode = 'paper';
    g.lineup.forEach(item => { if (!item.results) item.results = []; });
    let maxCols = 5;
    g.lineup.forEach(item => { if (item.results.length >= maxCols) maxCols = item.results.length + 1; });
    currentAtBatColumns = maxCols;
    renderAtBatMatrix();
}

function setAtBatView(mode) {
    currentGameForScore.atBatViewMode = mode;
    renderAtBatMatrix();
}

function renderAtBatMatrix() {
    const g = currentGameForScore;
    const viewMode = g.atBatViewMode || 'paper';

    let toggleHtml = `
        <div class="view-toggle-container">
            <button class="btn-toggle ${viewMode === 'paper' ? 'active' : ''}" onclick="setAtBatView('paper')">📄 スコアブック方式 (回ごと)</button>
            <button class="btn-toggle ${viewMode === 'list' ? 'active' : ''}" onclick="setAtBatView('list')">📝 従来方式 (打席順)</button>
        </div>
    `;

    let headerHtml = `<th>順</th><th class="th-left">選手</th>`;
    let rowsHtml = '';
    let listModeBtnsHtml = '';

    if (viewMode === 'paper') {
        let maxInning = Math.max(9, g.innings ? g.innings.length : 9);
        let cycleMap = {};

        g.lineup.forEach(item => {
            let playerCycles = {};
            (item.results || []).forEach(res => {
                let inn = Number(res.inning) || 1;
                maxInning = Math.max(maxInning, inn);
                playerCycles[inn] = (playerCycles[inn] || 0) + 1;
            });
            for (let inn in playerCycles) {
                cycleMap[inn] = Math.max(cycleMap[inn] || 1, playerCycles[inn]);
            }
        });

        let columns = [];
        let headerColumns = [];
        for (let i = 1; i <= maxInning; i++) {
            let cycles = cycleMap[i] || 1;
            headerColumns.push({ inning: i, count: cycles });
            for (let c = 0; c < cycles; c++) { columns.push({ inning: i, cycle: c }); }
        }

        headerColumns.forEach(col => {
            if (col.count > 1) {
                headerHtml += `<th colspan="${col.count}">${col.inning}回</th>`;
            } else {
                headerHtml += `<th>${col.inning}回</th>`;
            }
        });

        rowsHtml = g.lineup.map((item, lineIdx) => {
            const pName = players.find(p => String(p.id) === String(item.playerId))?.name || "不明";
            const safeName = escapeHTML(pName);
            let colsHtml = columns.map(col => {
                let playerAtBatsInInning = (item.results || []).filter(r => (r.inning || 1) == col.inning);
                let resData = playerAtBatsInInning[col.cycle];

                if (resData) {
                    let originalIndex = item.results.indexOf(resData);
                    const text = resData.result || "";
                    const rbiText = resData.rbi > 0 ? `<span class="rbi-text">${resData.rbi}打点</span>` : "";
                    const runText = resData.runs > 0 ? `<span class="runs-text">生還</span>` : "";
                    const stealText = resData.steal > 0 ? `<span class="steal-text">${resData.steal}盗</span>` : "";
                    return `<td class="atbat-cell filled" onclick="openAtBatInput(${lineIdx}, ${originalIndex}, ${col.inning})">${text}${rbiText}${runText}${stealText}</td>`;
                } else {
                    return `<td class="atbat-cell" onclick="openAtBatInput(${lineIdx}, null, ${col.inning})"></td>`;
                }
            }).join('');
            return `<tr><td class="td-center-bold">${lineIdx + 1}</td><td class="team-name">${safeName}<br><span class="player-pos-sub">${item.position}</span></td>${colsHtml}</tr>`;
        }).join('');
    } else {
        let maxCols = 5;
        g.lineup.forEach(item => { if (item.results.length >= maxCols) maxCols = item.results.length + 1; });
        currentAtBatColumns = maxCols;

        for (let i = 0; i < currentAtBatColumns; i++) headerHtml += `<th>第${i + 1}打席</th>`;

        rowsHtml = g.lineup.map((item, lineIdx) => {
            const pName = players.find(p => String(p.id) === String(item.playerId))?.name || "不明";
            const safeName = escapeHTML(pName);
            let colsHtml = "";
            for (let atBatIdx = 0; atBatIdx < currentAtBatColumns; atBatIdx++) {
                const resData = item.results[atBatIdx];
                const innBadge = resData && resData.inning ? `<span class="inning-badge">[${resData.inning}回]</span><br>` : "";
                const text = resData && resData.result ? resData.result : "";
                const rbiText = resData && resData.rbi > 0 ? `<span class="rbi-text">${resData.rbi}打点</span>` : "";
                const runText = resData && resData.runs > 0 ? `<span class="runs-text">生還</span>` : "";
                const stealText = resData && resData.steal > 0 ? `<span class="steal-text">${resData.steal}盗</span>` : "";
                const isFilled = text !== "" ? "filled" : "";
                colsHtml += `<td class="atbat-cell ${isFilled}" onclick="openAtBatInput(${lineIdx}, ${atBatIdx}, null)">${innBadge}${text}${rbiText}${runText}${stealText}</td>`;
            }
            return `<tr><td class="td-center-bold">${lineIdx + 1}</td><td class="team-name">${safeName}<br><span class="player-pos-sub">${item.position}</span></td>${colsHtml}</tr>`;
        }).join('');

        listModeBtnsHtml = `
            <div class="flex-gap-8 mt-10 admin-only">
                <button class="btn-small-action btn-small-gray flex-1" onclick="addAtBatColumn()">＋ 列を追加</button>
                <button class="btn-small-action bg-danger flex-1" onclick="removeAtBatColumn()">ー 列を削除</button>
            </div>`;
    }

    const safeOpponent = escapeHTML(g.opponent);
    document.getElementById('modal-title').innerText = "打撃成績の入力";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <p class="modal-vs-title">vs ${safeOpponent}</p>
            ${toggleHtml}
            <p class="help-text mb-10">入力したい打席の枠をタップしてください。</p>
            <div class="score-table-container">
                <table class="score-table atbat-table">
                    <thead><tr>${headerHtml}</tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
            ${listModeBtnsHtml}
            <div class="modal-btns mt-15">
                <button class="btn-save bg-gray" onclick="closeModal();">閉じる</button>
            </div>
            
            <div class="mt-20">
                ${getScoreBannerHtml()}
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function removeAtBatColumn() {
    if (currentAtBatColumns > 1) {
        currentAtBatColumns--;
        renderAtBatMatrix();
    } else {
        alert("これ以上打席列を削除できません。");
    }
}
function addAtBatColumn() {
    currentAtBatColumns++;
    renderAtBatMatrix();
}

function openAtBatInput(lineIdx, atBatIdx, targetInning) {
    if (!isCurrentUserAdmin()) return alert("【閲覧専用モード】\nこの操作は管理者のみ可能です。");
    const g = currentGameForScore;
    const viewMode = g.atBatViewMode || 'paper';
    const item = g.lineup[lineIdx];
    const player = players.find(p => String(p.id) === String(item.playerId));
    const pName = player ? player.name : "不明";

    const isNewInPaper = (atBatIdx === null);

    let defaultInning = targetInning;
    if (!defaultInning) {
        let prevLineIdx = lineIdx - 1;
        if (prevLineIdx < 0) prevLineIdx = g.lineup.length - 1;
        if (g.lineup[prevLineIdx] && g.lineup[prevLineIdx].results.length > 0) {
            defaultInning = g.lineup[prevLineIdx].results[g.lineup[prevLineIdx].results.length - 1].inning || 1;
        } else {
            defaultInning = 1;
        }
    }

    const currentRes = isNewInPaper
        ? { result: "", rbi: 0, runs: 0, steal: 0, inning: defaultInning }
        : (item.results[atBatIdx] || { result: "", rbi: 0, runs: 0, steal: 0, inning: defaultInning });

    // 案B：犠打と犠飛を分割（過去データの「犠打・犠飛」が残っている場合も表示互換を維持）
    const resultOptions = ['', '単打', '二塁打', '三塁打', '本塁打', '四死球', '三振', '内野ゴロ', '内野フライ', '外野フライ', 'エラー出塁', '犠打', '犠飛'];
    if (currentRes.result === '犠打・犠飛') {
        resultOptions.push('犠打・犠飛');
    }

    let titleText = viewMode === 'paper' ? `【${currentRes.inning}回】 ${pName}` : `第${atBatIdx + 1}打席: ${pName}`;

    document.getElementById('modal-title').innerText = titleText;
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="flex-gap-8 mt-10">
                <div class="flex-1"><label>イニング:</label>
                    <select id="ab-inning" class="large-select w-100">
                        ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => `<option value="${n}" ${Number(currentRes.inning) === n ? 'selected' : ''}>${n}回</option>`).join('')}
                    </select>
                </div>
                <div class="flex-2"><label>結果:</label>
                    <select id="ab-result" class="large-select w-100">
                        ${resultOptions.map(opt => `<option value="${opt}" ${currentRes.result === opt ? 'selected' : ''}>${opt === '' ? '-- 選択 --' : opt}</option>`).join('')}
                    </select>
                </div>
            </div>

            <div class="flex-gap-8 mt-10">
                <div class="flex-1"><label>打点:</label>
                    <select id="ab-rbi" class="large-select w-100">${[0, 1, 2, 3, 4].map(n => `<option value="${n}" ${Number(currentRes.rbi) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
                </div>
                <div class="flex-1"><label>得点(生還):</label>
                    <select id="ab-runs" class="large-select w-100">${[0, 1].map(n => `<option value="${n}" ${Number(currentRes.runs) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
                </div>
                <div class="flex-1"><label>盗塁:</label>
                    <select id="ab-steal" class="large-select w-100">${[0, 1, 2, 3, 4].map(n => `<option value="${n}" ${Number(currentRes.steal) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
                </div>
            </div>
            
            <div class="modal-btns mt-20">
                <div class="atbat-nav-btns">
                    <button class="btn-save-blue btn-save bg-blue" onclick="saveAndPrevAtBat(${lineIdx}, ${isNewInPaper ? 'null' : atBatIdx})">⬅ 前の打者</button>
                    <button class="btn-save-blue btn-save bg-blue" onclick="saveAndNextAtBat(${lineIdx}, ${isNewInPaper ? 'null' : atBatIdx})">次の打者 ➡</button>
                </div>
                <button class="btn-save-green btn-save bg-green" onclick="saveAtBatInput(${lineIdx}, ${isNewInPaper ? 'null' : atBatIdx})">決定して表に戻る</button>
                <button class="btn-delete bg-danger" onclick="clearAtBatInput(${lineIdx}, ${isNewInPaper ? 'null' : atBatIdx})">この打席を空欄にする</button>
                <button class="btn-edit-mode bg-gray" onclick="renderAtBatMatrix()">キャンセル</button>
            </div>
            
            <div class="mt-20">
                ${getScoreBannerHtml()}
            </div>
        </div>
    `;
}

function saveAndPrevAtBat(lineIdx, atBatIdx) {
    if (!checkAdmin()) return;

    const targetInning = Number(document.getElementById('ab-inning').value);
    const viewMode = currentGameForScore.atBatViewMode || 'paper';

    const currentResultVal = document.getElementById('ab-result').value;
    if (atBatIdx !== null || currentResultVal !== "") {
        saveAtBatInput(lineIdx, atBatIdx);
    }

    let prevLine = lineIdx - 1;
    if (prevLine < 0) prevLine = currentGameForScore.lineup.length - 1;
    const prevResults = currentGameForScore.lineup[prevLine].results || [];

    if (viewMode === 'paper') {
        let existingIdx = -1;
        for (let i = prevResults.length - 1; i >= 0; i--) {
            if (Number(prevResults[i].inning) === targetInning) {
                existingIdx = i;
                break;
            }
        }
        openAtBatInput(prevLine, existingIdx === -1 ? null : existingIdx, targetInning);
    } else {
        let prevAtBat = prevResults.length > 0 ? prevResults.length - 1 : 0;
        openAtBatInput(prevLine, prevAtBat, targetInning);
    }
}

function saveAndNextAtBat(lineIdx, atBatIdx) {
    if (!checkAdmin()) return;

    const targetInning = Number(document.getElementById('ab-inning').value);
    const viewMode = currentGameForScore.atBatViewMode || 'paper';

    const currentResultVal = document.getElementById('ab-result').value;
    if (atBatIdx !== null || currentResultVal !== "") {
        saveAtBatInput(lineIdx, atBatIdx);
    }

    let nextLine = lineIdx + 1;
    if (nextLine >= currentGameForScore.lineup.length) nextLine = 0;
    const nextResults = currentGameForScore.lineup[nextLine].results || [];

    if (viewMode === 'paper') {
        openAtBatInput(nextLine, null, targetInning);
    } else {
        let nextAtBat = nextResults.length;
        if (nextAtBat >= currentAtBatColumns) currentAtBatColumns = nextAtBat + 1;
        openAtBatInput(nextLine, nextAtBat, targetInning);
    }
}

function saveAtBatInput(lineIdx, atBatIdx) {
    if (!checkAdmin()) return;
    let inningVal = Number(document.getElementById('ab-inning').value);
    let newData = {
        result: document.getElementById('ab-result').value,
        rbi: Number(document.getElementById('ab-rbi').value),
        runs: Number(document.getElementById('ab-runs').value),
        steal: Number(document.getElementById('ab-steal').value),
        inning: inningVal
    };

    if (atBatIdx === null) {
        currentGameForScore.lineup[lineIdx].results.push(newData);
    } else {
        currentGameForScore.lineup[lineIdx].results[atBatIdx] = newData;
    }
    currentGameForScore.lineup[lineIdx].results.sort((a, b) => (a.inning || 1) - (b.inning || 1));
    saveAndRefreshGames();
    renderAtBatMatrix();
}

function clearAtBatInput(lineIdx, atBatIdx) {
    if (!checkAdmin()) return;
    if (atBatIdx !== null) {
        currentGameForScore.lineup[lineIdx].results.splice(atBatIdx, 1);
    }
    saveAndRefreshGames();
    renderAtBatMatrix();
}

function showScoreInputModal(gameId) {
    currentGameForScore = games.find(game => game.id === gameId);
    if (!currentGameForScore.innings) currentGameForScore.innings = Array(9).fill().map(() => ({ us: "", them: "" }));
    const isAdmin = isCurrentUserAdmin();
    const canFinish = canFinishTrialGame(gameId);

    const isFinishLockedByTrial = (currentTeamMode === 'trial' && !canFinish);
    const disabledAttr = (isAdmin && !isFinishLockedByTrial) ? "" : "disabled";
    const labelClass = (isAdmin && !isFinishLockedByTrial) ? "" : "disabled-label";

    const trialLimitNoticeHtml = isFinishLockedByTrial ? `
        <div class="trial-limit-notice">
            <p class="trial-limit-title">🔒 体験版の集計上限（累計${MAX_TRIAL_FINISHED_GAMES}試合）に達しました</p>
            <p class="help-text-small mb-10">スコアの入力・保存は引き続き可能ですが、4試合目以降を「終了」にして成績に反映するには無料アカウント登録が必要です（登録時に今のチームデータをそのまま引き継げます）。</p>
            <button class="btn-small-action btn-small-orange w-100 p-10" onclick="goToLoginFromTrial(true)">無料アカウント登録して集計する</button>
        </div>
    ` : "";

    document.getElementById('modal-title').innerText = "イニングスコア入力";

    const safeOpponent = escapeHTML(currentGameForScore.opponent);

    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <p class="modal-vs-title-lg mb-10">vs ${safeOpponent}</p>
            
            <div class="score-nav-btns">
                <button class="btn-jump-stats" onclick="jumpFromScoreTo('atbat', ${gameId})">打撃成績へ</button>
                <button class="btn-jump-stats pitcher" onclick="jumpFromScoreTo('pitcher', ${gameId})">投手成績へ</button>
            </div>

            <div id="score-board-wrapper"></div>
            
            <div class="flex-gap-8 mt-10 admin-only">
                <button class="btn-small-action btn-small-gray flex-1" onclick="addInning()">＋ イニング追加</button>
                <button class="btn-small-action bg-danger flex-1" onclick="removeInning()">ー イニング削除</button>
            </div>
            <label class="checkbox-label-row ${labelClass} mt-10">
                <input type="checkbox" id="s-finished" class="chk-finished" ${currentGameForScore.isFinished && !isFinishLockedByTrial ? 'checked' : ''} ${disabledAttr}>
                この試合を終了とする（集計に反映）
            </label>
            ${trialLimitNoticeHtml}
            <div class="modal-btns mt-20">
                <button class="btn-save admin-only" onclick="saveScoreBoard()">スコアを保存して閉じる</button>
            </div>
        </div>
    `;
    renderScoreBoardTable();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function applyFinishedCheckboxToGame(g, finishCheckbox) {
    if (!finishCheckbox) return;
    if (finishCheckbox.checked) {
        if (currentTeamMode === 'trial') {
            if (canFinishTrialGame(g.id)) {
                g.isFinished = true;
                addTrialCountedGameId(g.id);
            } else {
                g.isFinished = false;
                alert(`体験版で終了（成績集計）できるのは累計${MAX_TRIAL_FINISHED_GAMES}試合までです。\n4試合目以降を集計するには無料アカウント登録を行ってください。`);
            }
        } else {
            g.isFinished = true;
        }
    } else {
        g.isFinished = false;
    }
}

function jumpFromScoreTo(destination, gameId) {
    if (isCurrentUserAdmin()) {
        const g = currentGameForScore;
        g.score.us = g.innings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0);
        g.score.them = g.innings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0);
        const finishCheckbox = document.getElementById('s-finished');
        applyFinishedCheckboxToGame(g, finishCheckbox);

        saveAndRefreshGames();
        updateTeamRecord();
    }

    if (destination === 'atbat') {
        showAtBatMatrixModal(gameId);
    } else if (destination === 'pitcher') {
        showPitcherModal(gameId);
    }
}

function removeInning() {
    if (currentGameForScore.innings.length > 1) {
        currentGameForScore.innings.pop();
        renderScoreBoardTable();
    } else {
        alert("これ以上イニングを削除できません。");
    }
}

function renderScoreBoardTable() {
    const g = currentGameForScore;
    const headerHtml = g.innings.map((_, i) => `<th>${i + 1}</th>`).join('');

    const isAdmin = isCurrentUserAdmin();

    const createCounterHtml = (index, team, value) => {
        const valStr = (value === "" || value === undefined) ? "0" : value;
        if (!isAdmin) return `<span class="score-value">${valStr}</span>`;

        return `
            <div class="score-counter-vertical">
                <button class="btn-spinner-vertical" onclick="adjustInningScore(${index}, '${team}', 1)">▲</button>
                <span class="score-value-vertical">${valStr}</span>
                <button class="btn-spinner-vertical" onclick="adjustInningScore(${index}, '${team}', -1)">▼</button>
            </div>
        `;
    };

    const usCells = g.innings.map((inning, i) => `<td>${createCounterHtml(i, 'us', inning.us)}</td>`).join('');
    const themCells = g.innings.map((inning, i) => `<td>${createCounterHtml(i, 'them', inning.them)}</td>`).join('');

    let totalUs = g.innings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0);
    let totalThem = g.innings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0);

    const isUsBattingFirst = g.side === "先攻";
    const themSide = isUsBattingFirst ? "後攻" : "先攻";

    const myTeamFull = document.getElementById('team-name-input').value || "自チーム";
    const myTeamInitial = escapeHTML(myTeamFull.charAt(0));

    const opponentFull = g.opponent || "相手";
    const opponentInitial = escapeHTML(opponentFull.charAt(0));

    const usRow = `<tr><td class="team-name text-center">${myTeamInitial}<br><span class="player-pos-sub">(${g.side.charAt(0)})</span></td>${usCells}<td id="score-total-us" class="score-total">${totalUs}</td></tr>`;
    const themRow = `<tr><td class="team-name text-center">${opponentInitial}<br><span class="player-pos-sub">(${themSide.charAt(0)})</span></td>${themCells}<td id="score-total-them" class="score-total">${totalThem}</td></tr>`;

    const tbodyHtml = isUsBattingFirst ? (usRow + themRow) : (themRow + usRow);

    document.getElementById('score-board-wrapper').innerHTML = `
        <div class="score-table-container">
            <table class="score-table">
                <thead><tr><th></th>${headerHtml}<th>計</th></tr></thead>
                <tbody>
                    ${tbodyHtml}
                </tbody>
            </table>
        </div>
    `;
}

function adjustInningScore(index, team, delta) {
    if (!checkAdmin()) return;
    const currentVal = parseInt(currentGameForScore.innings[index][team]) || 0;
    let newVal = currentVal + delta;

    if (newVal < 0) newVal = 0;

    currentGameForScore.innings[index][team] = String(newVal);
    renderScoreBoardTable();
}

function addInning() {
    currentGameForScore.innings.push({ us: "", them: "" });
    renderScoreBoardTable();
}

function saveScoreBoard() {
    if (!checkAdmin()) return;
    const g = currentGameForScore;
    g.score.us = g.innings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0);
    g.score.them = g.innings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0);
    const finishCheckbox = document.getElementById('s-finished');
    applyFinishedCheckboxToGame(g, finishCheckbox);
    saveAndRefreshGames();
    updateTeamRecord();
    closeModal();
}

function deleteGame(id) {
    if (!checkAdmin()) return;

    if (confirm("この試合情報を完全に削除しますか？\n（※入力済みの成績データもすべて消去されます）")) {
        games = games.filter(g => g.id !== id);
        saveAndRefreshGames();
        updateTeamRecord();

        closeModal();
    }
}

// Firebaseへの保存とローカル（体験版 / チュートリアル）への保存を分岐させる
async function saveAndRefreshPlayers() {
    renderPlayerList();
    if (currentTeamMode === 'tutorial') {
        updateLocalTeamData(TEST_TEAM_KEY, 'players', players);
        return;
    }
    if (currentTeamMode === 'trial') {
        updateLocalTeamData(TRIAL_TEAM_KEY, 'players', players);
        return;
    }
    if (currentTeamId && currentTeamMode === 'cloud') {
        try { await db.collection("teams").doc(currentTeamId).update({ players: players }); }
        catch (e) { console.error("選手保存エラー", e); }
    }
}

async function saveAndRefreshGames() {
    renderGameList();
    renderStatsPage();
    updateTrialBanner();
    if (currentTeamMode === 'tutorial') {
        updateLocalTeamData(TEST_TEAM_KEY, 'games', games);
        return;
    }
    if (currentTeamMode === 'trial') {
        updateLocalTeamData(TRIAL_TEAM_KEY, 'games', games);
        return;
    }
    if (currentTeamId && currentTeamMode === 'cloud') {
        try { await db.collection("teams").doc(currentTeamId).update({ games: games }); }
        catch (e) { console.error("試合保存エラー", e); }
    }
}

function updateLocalTeamData(storageKey, key, value) {
    const localDataStr = localStorage.getItem(storageKey);
    if (localDataStr) {
        const data = JSON.parse(localDataStr);
        data[key] = value;
        localStorage.setItem(storageKey, JSON.stringify(data));
    }
}

function updateLocalTeamFields(storageKey, fieldsObj) {
    const localDataStr = localStorage.getItem(storageKey);
    if (localDataStr) {
        const data = JSON.parse(localDataStr);
        Object.assign(data, fieldsObj);
        localStorage.setItem(storageKey, JSON.stringify(data));
    }
}

function showHelpModal(pageId) {
    const helpData = {
        login: {
            title: "ログイン・新規登録・体験版の使い方",
            content: `
                <div class="help-content-modal">
                    <p class="help-section-title text-blue">【まずは試したい方（体験版）】</p>
                    <p>・「ログインせずにお試し（体験版）」から登録なしで操作を体験できます。</p>
                    <p>・自チーム1つ（累計3試合の集計まで）とチュートリアルが使え、あとから無料登録すると自チームをそのまま引き継げます。</p>
                    <hr class="modal-hr">
                    <p class="help-section-title">【はじめての方（新規登録）】</p>
                    <p>1. お使いの「メールアドレス」と「パスワード(6文字以上)」を入力します。</p>
                    <p>2. 「登録して始める」ボタンを押します。</p>
                    <hr class="modal-hr">
                    <p class="help-section-title">【すでに登録済みの方（ログイン）】</p>
                    <p>登録した「メールアドレス」と「パスワード」を入力し、ログインしてください。</p>
                </div>`
        },
        team: {
            title: "チーム情報の使い方",
            content: `
                <div class="help-content-modal">
                    <p>・チームの基本情報と、所属する<strong>選手の名簿</strong>を管理します。</p>
                    <p>・「選手登録」からメンバーを追加してください（現役選手の背番号重複はできません）。</p>
                    <p>・<strong>チーム招待ID</strong>は画面の一番下にあります。新メンバーを招待する際にご活用ください。</p>
                    <p>・ログイン時のデータはクラウドへ保存されるため、手動でのバックアップは不要です。</p>
                </div>`
        },
        game: {
            title: "試合管理・スコア入力の使い方",
            content: `
                <div class="help-content-modal">
                    <p>試合の予定作成からスコア入力・結果レポートの出力までを行います。</p>
                    
                    <p class="help-section-title text-grass">【1. 試合の準備】</p>
                    <p>・「新規試合登録」から対戦相手や参加者を登録します。</p>
                    <p>・試合カードを開き、「スタメン・打順」からオーダーを組みます。</p>
                    
                    <p class="help-section-title text-blue">【2. スコア入力】</p>
                    <p>・<strong>画面遷移：</strong> 成績入力画面の上部に現在のスコアが常時表示され、ボタン一つで「スコアボード」と「成績入力画面」を行き来できます。</p>
                    <p>・<strong>打撃成績：</strong> 「前の打者」「次の打者」ボタンを使えば、画面を閉じずにサクサク入力できます（盗塁の記録に便利です）。</p>
                    <p>・<strong>投手成績：</strong> 投球回は「▲▼」ボタンでアウトを記録すると、自動でイニングが繰り上がります。</p>
                    <p>・<strong>スコアボード：</strong> 先攻・後攻が自動連動し、「▲▼」ボタンで直感的に得点を入力できます。</p>
                    
                    <p class="help-section-title text-orange">【3. 試合の終了・レポート共有】</p>
                    <p>・試合が終わったら「イニングスコアボード」を開き、<strong>『この試合を終了とする』にチェックを入れて保存</strong>してください。これで成績に反映されます。</p>
                    <p>・通常チームでは<strong>「試合結果レポート出力」</strong>から、スコアボード・打撃・投手リレーをまとめた画像（PNG）やPDFを作成してLINEグループへそのまま共有できます。</p>
                </div>`
        },
        stats: {
            title: "成績の使い方",
            content: `
                <div class="help-content-modal">
                    <p>・「終了済」になった試合のデータと取り込んだ過去成績から、<strong>個人の打撃成績（出塁率・OPS含む）と投手成績を自動で計算</strong>して表示します。</p>
                    <p>・「表示年」のプルダウンで年ごとの成績に絞り込めます。</p>
                    <p>・管理者は<strong>「⚙️ 規定値設定」</strong>から、規定打席・規定投球回を「試合数 × 倍率（切り捨て）」または「直接指定（固定値）」で設定できます。</p>
                    <p>・<strong>「規定未到達」「助っ人」</strong>のボタンをタップすると、表示対象をワンタップで切り替えられます。</p>
                    <p>・管理者は<strong>「📥 過去成績インポート / 管理 (CSV)」</strong>から、過去年度の年間成績やチーム戦績を一括取り込みできます。</p>
                    <p>・通常チームでは<strong>「シーズン総括レポート出力」</strong>から、部門別タイトル表彰（規定適用）と規定到達／未到達に分けた成績一覧を画像（PNG）またはPDFで出力できます。</p>
                </div>`
        }
    };

    const data = helpData[pageId];
    if (!data) return;

    document.getElementById('modal-title').innerText = data.title;
    document.getElementById('modal-body').innerHTML = data.content;
    document.getElementById('modal-overlay').style.display = 'flex';
}

/**
 * 🌟 成績・表示の更新
 */
function updateTeamRecord() {
    const el = document.getElementById('team-record');
    if (!el) return;
    const finishedGames = games.filter(g => g.isFinished);
    const legacyRecords = (legacyStats && legacyStats.teamRecords) ? legacyStats.teamRecords : {};

    const yearSet = new Set(finishedGames.map(g => g.date.substring(0, 4)));
    Object.keys(legacyRecords).forEach(y => yearSet.add(String(y)));
    const years = [...yearSet].sort((a, b) => b - a);

    let selectEl = document.getElementById('record-year-select');
    if (!selectEl) {
        selectEl = document.createElement('select');
        selectEl.id = 'record-year-select';
        selectEl.className = 'record-year-select';
        selectEl.onchange = function() {
            currentRecordYear = this.value;
            updateTeamRecord();
        };
        el.parentNode.insertBefore(selectEl, el);
    }

    selectEl.innerHTML = `<option value="all" ${currentRecordYear === 'all' ? 'selected' : ''}>通算成績</option>` +
        years.map(y => `<option value="${y}" ${currentRecordYear === String(y) ? 'selected' : ''}>${y}年</option>`).join('');

    let wins = 0, losses = 0, draws = 0;
    finishedGames.forEach(g => {
        if (currentRecordYear !== "all" && g.date.substring(0, 4) !== currentRecordYear) return;
        if (g.score.us > g.score.them) wins++;
        else if (g.score.us < g.score.them) losses++;
        else draws++;
    });

    Object.entries(legacyRecords).forEach(([y, rec]) => {
        if (currentRecordYear !== "all" && String(y) !== currentRecordYear) return;
        if (!rec) return;
        wins += (parseInt(rec.wins, 10) || 0);
        losses += (parseInt(rec.losses, 10) || 0);
        draws += (parseInt(rec.draws, 10) || 0);
    });

    el.innerText = `${wins}勝 ${losses}敗 ${draws}分`;
}

function changeStatsYear(year) {
    currentStatsYear = year;
    renderStatsPage();
}

function toggleIncludeUnqualified() {
    includeUnqualifiedStats = !includeUnqualifiedStats;
    renderStatsPage();
}

function toggleIncludeAssistantStats() {
    includeAssistantStats = !includeAssistantStats;
    renderStatsPage();
}

// 🌟 規定値の詳細確認モーダル（全員閲覧可・管理者は設定画面へ遷移可能）
function showRegulationInfoModal() {
    const { teamRecord } = calculateStatsData(currentStatsYear);
    const yearLabel = currentStatsYear === 'all' ? '通算' : `${currentStatsYear}年`;
    const reg = calculateRegulationValues(teamRecord.total);

    document.getElementById('modal-title').innerText = "適用中の規定値";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="pdf-modal-info">
                対象：${yearLabel}（全 ${teamRecord.total}試合）
            </div>
            <div class="pdf-reg-summary">
                <strong>現在の規定条件</strong><br>
                ・規定打席：${reg.paDetailLabel}<br>
                ・規定投球回：${reg.ipDetailLabel}
            </div>
            <p class="help-text">※規定未到達の選手も含めて一覧を見たい場合は、「規定未到達：含めない」ボタンをタップして切り替えてください。</p>
            <div class="modal-btns mt-10">
                <button class="btn-save admin-only" onclick="showRegulationModal()">⚙️ 規定値設定を変更する</button>
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">閉じる</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

// 🌟 打撃・投手成績テーブル横のインフォメーションモーダル
function showStatsTableInfoModal(type) {
    const isBatting = (type === 'batting');
    const title = isBatting ? "打撃成績の見方・並び替え" : "投手成績の見方・並び替え";

    const detailHtml = isBatting
        ? `
            <p class="help-section-title text-blue">【打撃指標の補足】</p>
            <p>・<strong>犠打／犠飛：</strong> 犠打＝犠牲バント、犠飛＝犠牲フライを表します。</p>
            <p>・<strong>出塁率：</strong>（安打＋四死球）÷（打数＋四死球＋犠飛）</p>
            <p>・<strong>OPS：</strong> 出塁率 ＋ 長打率（打者の総合的な攻撃力を示す指標）</p>
            <p>・<strong>横スクロール：</strong> 表を横に動かしても「氏名」列は左端に固定されます。</p>
        `
        : `
            <p class="help-section-title text-blue">【投手指標の補足】</p>
            <p>・<strong>防御率：</strong> 草野球の7イニング制（自責点 × 7 ÷ 投球回）で自動計算されます。</p>
            <p>・試合全体の失点ではなく、投手成績で入力した<strong>自責点</strong>が基準になります。</p>
            <p>・<strong>横スクロール：</strong> 表を横に動かしても「氏名」列は左端に固定されます。</p>
        `;

    document.getElementById('modal-title').innerText = title;
    document.getElementById('modal-body').innerHTML = `
        <div class="help-content-modal">
            <p class="help-section-title text-grass">【並び替え（ソート）方法】</p>
            <p>・表の項目名（${isBatting ? '打率・OPS・本塁打・打点など' : '防御率・投球回・奪三振など'}）をタップすると、その項目の<strong>成績が良い順</strong>に並び替えできます。</p>
            <p>・同じ項目名をもう一度タップすると、昇順／降順が反転します。</p>
            <hr class="modal-hr">
            ${detailHtml}
            <div class="modal-btns mt-15">
                <button class="btn-save bg-gray" onclick="closeModal()">閉じる</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

/**
 * 🌟 規定値設定モーダル（成績ナビゲーション・管理者限定）
 */
function showRegulationModal() {
    if (!checkAdmin()) return;

    const cfg = currentRegConfig;

    document.getElementById('modal-title').innerText = "規定値設定（成績・表彰）";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <p class="help-text">成績画面の絞り込みやPDF・画像レポートのタイトル表彰に適用する規定条件を設定します（管理者のみ変更可能）。</p>

            <div class="reg-setting-block">
                <p class="reg-setting-title">🏏 規定打席（打撃成績・首位打者・最高OPS）</p>
                <select id="modal-reg-pa-mode" onchange="updateRegulationModalUI()">
                    <option value="none" ${cfg.paMode === 'none' ? 'selected' : ''}>規定なし</option>
                    <option value="mult" ${cfg.paMode === 'mult' ? 'selected' : ''}>試合数 × 倍率（切り捨て）</option>
                    <option value="fixed" ${cfg.paMode === 'fixed' ? 'selected' : ''}>打席数を直接指定（固定）</option>
                </select>
                <div id="modal-reg-pa-mult-wrap" class="reg-input-row">
                    <span class="reg-prefix">試合数 ×</span>
                    <input type="number" inputmode="decimal" id="modal-reg-pa-mult" class="reg-mult-input" min="0" step="0.1" value="${cfg.paMult || ''}" placeholder="例: 2.1" oninput="updateRegulationModalPreview()">
                </div>
                <div id="modal-reg-pa-fixed-wrap" class="reg-input-row">
                    <input type="number" inputmode="numeric" id="modal-reg-pa-fixed" class="reg-mult-input" min="0" step="1" value="${cfg.paFixed || ''}" placeholder="例: 15" oninput="updateRegulationModalPreview()">
                    <span class="reg-unit">打席以上</span>
                </div>
            </div>

            <div class="reg-setting-block pitcher-block">
                <p class="reg-setting-title">⚾ 規定投球回（投手成績・最優秀防御率）</p>
                <select id="modal-reg-ip-mode" onchange="updateRegulationModalUI()">
                    <option value="none" ${cfg.ipMode === 'none' ? 'selected' : ''}>規定なし</option>
                    <option value="mult" ${cfg.ipMode === 'mult' ? 'selected' : ''}>試合数 × 倍率（切り捨て）</option>
                    <option value="fixed" ${cfg.ipMode === 'fixed' ? 'selected' : ''}>投球回を直接指定（固定）</option>
                </select>
                <div id="modal-reg-ip-mult-wrap" class="reg-input-row">
                    <span class="reg-prefix">試合数 ×</span>
                    <input type="number" inputmode="decimal" id="modal-reg-ip-mult" class="reg-mult-input" min="0" step="0.1" value="${cfg.ipMult || ''}" placeholder="例: 0.8" oninput="updateRegulationModalPreview()">
                </div>
                <div id="modal-reg-ip-fixed-wrap" class="reg-input-row">
                    <input type="number" inputmode="numeric" id="modal-reg-ip-fixed" class="reg-mult-input" min="0" step="1" value="${cfg.ipFixed || ''}" placeholder="例: 10" oninput="updateRegulationModalPreview()">
                    <span class="reg-unit">回以上</span>
                </div>
            </div>

            <div id="modal-reg-preview" class="reg-preview-box"></div>

            <div class="modal-btns mt-10">
                <button class="btn-save admin-only" onclick="saveRegulationSettings()">設定を保存する</button>
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">キャンセル</button>
            </div>
        </div>
    `;
    updateRegulationModalUI();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function updateRegulationModalUI() {
    const paMode = document.getElementById('modal-reg-pa-mode')?.value || 'none';
    const ipMode = document.getElementById('modal-reg-ip-mode')?.value || 'none';

    const paMultWrap = document.getElementById('modal-reg-pa-mult-wrap');
    const paFixedWrap = document.getElementById('modal-reg-pa-fixed-wrap');
    const ipMultWrap = document.getElementById('modal-reg-ip-mult-wrap');
    const ipFixedWrap = document.getElementById('modal-reg-ip-fixed-wrap');

    if (paMultWrap) paMultWrap.classList.toggle('hidden', paMode !== 'mult');
    if (paFixedWrap) paFixedWrap.classList.toggle('hidden', paMode !== 'fixed');
    if (ipMultWrap) ipMultWrap.classList.toggle('hidden', ipMode !== 'mult');
    if (ipFixedWrap) ipFixedWrap.classList.toggle('hidden', ipMode !== 'fixed');

    updateRegulationModalPreview();
}

function updateRegulationModalPreview() {
    const previewEl = document.getElementById('modal-reg-preview');
    if (!previewEl) return;

    const draftConfig = {
        paMode: document.getElementById('modal-reg-pa-mode')?.value || 'none',
        paMult: normalizeRegulationMultiplier(document.getElementById('modal-reg-pa-mult')?.value),
        paFixed: normalizeRegulationFixed(document.getElementById('modal-reg-pa-fixed')?.value),
        ipMode: document.getElementById('modal-reg-ip-mode')?.value || 'none',
        ipMult: normalizeRegulationMultiplier(document.getElementById('modal-reg-ip-mult')?.value),
        ipFixed: normalizeRegulationFixed(document.getElementById('modal-reg-ip-fixed')?.value)
    };

    const { teamRecord } = calculateStatsData(currentStatsYear);
    const yearLabel = currentStatsYear === 'all' ? '通算' : `${currentStatsYear}年`;
    const reg = calculateRegulationValues(teamRecord.total, draftConfig);

    previewEl.innerHTML = `
        <strong>現在の表示年（${yearLabel}・${teamRecord.total}試合）での適用値：</strong><br>
        ・規定打席：${reg.paDetailLabel}<br>
        ・規定投球回：${reg.ipDetailLabel}
    `;
}

async function saveRegulationSettings() {
    if (!checkAdmin()) return;

    let paMode = document.getElementById('modal-reg-pa-mode')?.value || 'none';
    const paMult = normalizeRegulationMultiplier(document.getElementById('modal-reg-pa-mult')?.value);
    const paFixed = normalizeRegulationFixed(document.getElementById('modal-reg-pa-fixed')?.value);

    let ipMode = document.getElementById('modal-reg-ip-mode')?.value || 'none';
    const ipMult = normalizeRegulationMultiplier(document.getElementById('modal-reg-ip-mult')?.value);
    const ipFixed = normalizeRegulationFixed(document.getElementById('modal-reg-ip-fixed')?.value);

    if (paMode === 'mult' && paMult <= 0) paMode = 'none';
    if (paMode === 'fixed' && paFixed <= 0) paMode = 'none';
    if (ipMode === 'mult' && ipMult <= 0) ipMode = 'none';
    if (ipMode === 'fixed' && ipFixed <= 0) ipMode = 'none';

    const updateFields = {
        reg_pa_mode: paMode,
        reg_pa_mult: paMult,
        reg_pa_fixed: paFixed,
        reg_ip_mode: ipMode,
        reg_ip_mult: ipMult,
        reg_ip_fixed: ipFixed
    };

    try {
        if (currentTeamMode === 'tutorial') {
            updateLocalTeamFields(TEST_TEAM_KEY, updateFields);
        } else if (currentTeamMode === 'trial') {
            updateLocalTeamFields(TRIAL_TEAM_KEY, updateFields);
        } else if (currentTeamId && currentTeamMode === 'cloud') {
            await db.collection("teams").doc(currentTeamId).update(updateFields);
        }

        syncRegulationState(updateFields);
        closeModal();
        renderStatsPage();
    } catch (e) {
        console.error("規定値設定の保存エラー:", e);
        alert("規定値設定の保存に失敗しました: " + e.message);
    }
}

// 各項目の「成績が良い順（デフォルト方向）」の定義
const battingDefaultSortDir = {
    number: "asc",
    name: "asc",
    avg: "desc",
    obp: "desc",
    ops: "desc",
    games: "desc",
    pa: "desc",
    ab: "desc",
    hits: "desc",
    doubles: "desc",
    triples: "desc",
    hr: "desc",
    rbi: "desc",
    runs: "desc",
    sb: "desc",
    bb: "desc",
    sh: "desc",
    sf: "desc",
    so: "asc" // 三振は少ないほど好成績
};

const pitchingDefaultSortDir = {
    number: "asc",
    name: "asc",
    era: "asc",  // 防御率は低いほど好成績
    games: "desc",
    outs: "desc",
    hits: "asc", // 被安打は少ないほど好成績
    er: "asc",   // 自責点は少ないほど好成績
    so: "desc",
    bb: "asc"    // 四死球は少ないほど好成績
};

// 見出しタップ時に並び替えを切り替える関数
function sortStats(type, key) {
    if (type === "batting") {
        if (battingSort.key === key) {
            battingSort.dir = battingSort.dir === "desc" ? "asc" : "desc";
        } else {
            battingSort = { key: key, dir: battingDefaultSortDir[key] || "desc" };
        }
    } else if (type === "pitching") {
        if (pitchingSort.key === key) {
            pitchingSort.dir = pitchingSort.dir === "desc" ? "asc" : "desc";
        } else {
            pitchingSort = { key: key, dir: pitchingDefaultSortDir[key] || "desc" };
        }
    }
    renderStatsPage();
}

// 成績集計の共通ロジック（アプリ試合データ＋過去CSV成績を合算）
function calculateStatsData(year) {
    const finishedGames = games.filter(g => g.isFinished);
    const legacyRecords = (legacyStats && legacyStats.teamRecords) ? legacyStats.teamRecords : {};
    const legacyBatting = (legacyStats && Array.isArray(legacyStats.batting)) ? legacyStats.batting : [];
    const legacyPitching = (legacyStats && Array.isArray(legacyStats.pitching)) ? legacyStats.pitching : [];

    const yearSet = new Set(finishedGames.map(g => g.date.substring(0, 4)));
    Object.keys(legacyRecords).forEach(y => yearSet.add(String(y)));
    legacyBatting.forEach(item => { if (item && item.year) yearSet.add(String(item.year)); });
    legacyPitching.forEach(item => { if (item && item.year) yearSet.add(String(item.year)); });
    const years = [...yearSet].sort((a, b) => b - a);

    const targetGames = finishedGames.filter(g => year === "all" || g.date.substring(0, 4) === year);

    let wins = 0, losses = 0, draws = 0;
    targetGames.forEach(g => {
        if (g.score.us > g.score.them) wins++;
        else if (g.score.us < g.score.them) losses++;
        else draws++;
    });

    // 過去年度のチーム戦績を合算
    Object.entries(legacyRecords).forEach(([y, rec]) => {
        if (year !== "all" && String(y) !== String(year)) return;
        if (!rec) return;
        wins += (parseInt(rec.wins, 10) || 0);
        losses += (parseInt(rec.losses, 10) || 0);
        draws += (parseInt(rec.draws, 10) || 0);
    });

    const playerStats = {};
    const pitcherStats = {};
    players.forEach(p => {
        const isAssistant = (p.number !== "無" && p.number !== "" && !isNaN(p.number) && Number(p.number) >= 100);
        playerStats[p.id] = {
            id: p.id,
            name: p.name,
            furigana: p.furigana || p.name,
            number: p.number === "無" ? "-" : p.number,
            isAssistant: isAssistant,
            games: 0, pa: 0, ab: 0, hits: 0, doubles: 0, triples: 0, tb: 0, hr: 0, rbi: 0, runs: 0, sb: 0, bb: 0, so: 0, sh: 0, sf: 0
        };
        pitcherStats[p.id] = {
            id: p.id,
            name: p.name,
            furigana: p.furigana || p.name,
            number: p.number === "無" ? "-" : p.number,
            isAssistant: isAssistant,
            games: 0, outs: 0, hits: 0, er: 0, so: 0, bb: 0
        };
    });

    // 1. アプリ内の試合データを集計
    targetGames.forEach(g => {
        if (g.lineup) {
            g.lineup.forEach(item => {
                const pid = item.playerId;
                if (!pid || !playerStats[pid]) return;
                let playedInGame = false;
                (item.results || []).forEach(res => {
                    if (!res || !res.result) return;
                    playedInGame = true;
                    playerStats[pid].pa++;
                    playerStats[pid].rbi += (res.rbi || 0);
                    playerStats[pid].runs += (res.runs || 0);
                    playerStats[pid].sb += (res.steal || 0);
                    const r = res.result;
                    if (r === '単打') {
                        playerStats[pid].ab++; playerStats[pid].hits++; playerStats[pid].tb += 1;
                    } else if (r === '二塁打') {
                        playerStats[pid].ab++; playerStats[pid].hits++; playerStats[pid].doubles++; playerStats[pid].tb += 2;
                    } else if (r === '三塁打') {
                        playerStats[pid].ab++; playerStats[pid].hits++; playerStats[pid].triples++; playerStats[pid].tb += 3;
                    } else if (r === '本塁打') {
                        playerStats[pid].ab++; playerStats[pid].hits++; playerStats[pid].tb += 4; playerStats[pid].hr++;
                    } else if (['三振', '内野ゴロ', '内野フライ', '外野フライ', 'エラー出塁'].includes(r)) {
                        playerStats[pid].ab++;
                        if (r === '三振') playerStats[pid].so++;
                    } else if (r === '四死球') {
                        playerStats[pid].bb++;
                    } else if (r === '犠打') {
                        playerStats[pid].sh++;
                    } else if (r === '犠飛') {
                        playerStats[pid].sf++;
                    }
                    // ※旧データ「犠打・犠飛」は打席(pa)のみ加算し、打数・犠打・犠飛には含めない
                });
                if (playedInGame) playerStats[pid].games++;
            });
        }
        if (g.pitchers) {
            g.pitchers.forEach(item => {
                const pid = item.playerId;
                if (!pid || !pitcherStats[pid]) return;
                pitcherStats[pid].games++;
                pitcherStats[pid].outs += (parseInt(item.innings) || 0) * 3 + (parseInt(item.outs) || 0);
                pitcherStats[pid].hits += (parseInt(item.hits) || 0);
                pitcherStats[pid].er += (parseInt(item.er) || 0);
                pitcherStats[pid].so += (parseInt(item.so) || 0);
                pitcherStats[pid].bb += (parseInt(item.bb) || 0);
            });
        }
    });

    // 2. 過去CSV（打撃成績）を合算
    legacyBatting.forEach(item => {
        if (!item) return;
        if (year !== "all" && String(item.year) !== String(year)) return;
        const pid = item.playerId;
        if (!pid || !playerStats[pid]) return;

        const hits = parseInt(item.hits, 10) || 0;
        const doubles = parseInt(item.doubles, 10) || 0;
        const triples = parseInt(item.triples, 10) || 0;
        const hr = parseInt(item.hr, 10) || 0;
        const tb = hits + doubles + (triples * 2) + (hr * 3);

        playerStats[pid].games += (parseInt(item.games, 10) || 0);
        playerStats[pid].pa += (parseInt(item.pa, 10) || 0);
        playerStats[pid].ab += (parseInt(item.ab, 10) || 0);
        playerStats[pid].hits += hits;
        playerStats[pid].doubles += doubles;
        playerStats[pid].triples += triples;
        playerStats[pid].hr += hr;
        playerStats[pid].tb += tb;
        playerStats[pid].rbi += (parseInt(item.rbi, 10) || 0);
        playerStats[pid].runs += (parseInt(item.runs, 10) || 0);
        playerStats[pid].sb += (parseInt(item.sb, 10) || 0);
        playerStats[pid].bb += (parseInt(item.bb, 10) || 0);
        playerStats[pid].sh += (parseInt(item.sh, 10) || 0);
        playerStats[pid].sf += (parseInt(item.sf, 10) || 0);
        playerStats[pid].so += (parseInt(item.so, 10) || 0);
    });

    // 3. 過去CSV（投手成績）を合算
    legacyPitching.forEach(item => {
        if (!item) return;
        if (year !== "all" && String(item.year) !== String(year)) return;
        const pid = item.playerId;
        if (!pid || !pitcherStats[pid]) return;

        pitcherStats[pid].games += (parseInt(item.games, 10) || 0);
        pitcherStats[pid].outs += (parseInt(item.outs, 10) || 0);
        pitcherStats[pid].hits += (parseInt(item.hits, 10) || 0);
        pitcherStats[pid].so += (parseInt(item.so, 10) || 0);
        pitcherStats[pid].bb += (parseInt(item.bb, 10) || 0);
        pitcherStats[pid].er += (parseInt(item.er, 10) || 0);
    });

    let bStatsArray = Object.values(playerStats).map(s => {
        if (s.ab > 0) {
            s.avgNum = s.hits / s.ab;
            s.avg = formatRate(s.avgNum);
            s.slgNum = s.tb / s.ab;
        } else {
            s.avgNum = -1;
            s.avg = ".000";
            s.slgNum = -1;
        }

        const obpDenom = s.ab + s.bb + s.sf;
        if (obpDenom > 0) {
            s.obpNum = (s.hits + s.bb) / obpDenom;
            s.obp = formatRate(s.obpNum);
        } else {
            s.obpNum = -1;
            s.obp = ".000";
        }

        if (obpDenom > 0) {
            const slgVal = s.slgNum >= 0 ? s.slgNum : 0;
            s.opsNum = s.obpNum + slgVal;
            s.ops = formatRate(s.opsNum);
        } else {
            s.opsNum = -1;
            s.ops = ".000";
        }
        return s;
    });

    let pStatsArray = Object.values(pitcherStats).map(s => {
        let innFull = Math.floor(s.outs / 3);
        let innRem = s.outs % 3;
        s.ipDisplay = innRem > 0 ? `${innFull} ${innRem}/3` : `${innFull}`;
        s.era = s.outs > 0 ? ((s.er * 7 * 3) / s.outs).toFixed(2) : "-";
        s.eraNum = s.outs > 0 ? (s.er * 7 * 3) / s.outs : null;
        return s;
    });

    bStatsArray = bStatsArray.filter(s => s.pa > 0 || s.games > 0);
    pStatsArray = pStatsArray.filter(s => s.outs > 0 || s.games > 0);

    return {
        years,
        targetGames,
        teamRecord: { wins, losses, draws, total: wins + losses + draws },
        bStatsArray,
        pStatsArray
    };
}

function renderStatsPage() {
    const statsContainer = document.querySelector('#stats-page .card');
    if (!statsContainer) return;

    // 再描画前の横スクロール位置を記憶しておく
    const prevBattingContainer = document.getElementById('batting-stats-table-container');
    const prevPitchingContainer = document.getElementById('pitching-stats-table-container');
    const savedBattingScrollLeft = prevBattingContainer ? prevBattingContainer.scrollLeft : 0;
    const savedPitchingScrollLeft = prevPitchingContainer ? prevPitchingContainer.scrollLeft : 0;

    const { years, teamRecord, bStatsArray, pStatsArray } = calculateStatsData(currentStatsYear);
    const reg = calculateRegulationValues(teamRecord.total);

    let yearOptionsHtml = `<option value="all" ${currentStatsYear === 'all' ? 'selected' : ''}>通算</option>`;
    years.forEach(y => { yearOptionsHtml += `<option value="${y}" ${currentStatsYear === String(y) ? 'selected' : ''}>${y}年</option>`; });

    const filterHtml = `
        <div class="filter-container">
            <label class="filter-label">表示年:</label>
            <select id="stats-year-select" class="filter-select" onchange="changeStatsYear(this.value)">${yearOptionsHtml}</select>
        </div>
    `;

    // 規定未到達・助っ人のトグルボタン（全員操作可能）
    const unqualifiedToggleBtnHtml = `
        <button class="btn-unqualified-toggle ${includeUnqualifiedStats ? 'active' : ''}" onclick="toggleIncludeUnqualified()">
            ${includeUnqualifiedStats ? '規定未到達：含める' : '規定未到達：含めない'}
        </button>
    `;

    const assistantToggleBtnHtml = `
        <button class="btn-assistant-toggle ${includeAssistantStats ? 'active' : ''}" onclick="toggleIncludeAssistantStats()">
            ${includeAssistantStats ? '👤 助っ人：含める' : '👤 助っ人：含めない'}
        </button>
    `;

    // 管理者専用：過去成績インポートボタン
    const legacyManageBtnHtml = `
        <button class="btn-legacy-manage admin-only" onclick="showLegacyImportModal()">📥 過去成績インポート / 管理 (CSV)</button>
    `;

    // 規定値確認ボタン（タップでモーダル表示）＋フィルターボタン行＋過去成績管理ボタン
    let controlsHtml = "";
    if (reg.hasRegulation) {
        controlsHtml = `
            <div class="stats-controls-wrap">
                <button class="btn-reg-info-trigger" onclick="showRegulationInfoModal()">
                    <span>📏 規定値を確認（対象${teamRecord.total}試合）</span>
                    <span class="btn-reg-info-sub">タップで詳細 ▸</span>
                </button>
                <div class="stats-toggle-row">
                    ${unqualifiedToggleBtnHtml}
                    ${assistantToggleBtnHtml}
                </div>
                ${legacyManageBtnHtml}
            </div>
        `;
    } else {
        controlsHtml = `
            <div class="stats-controls-wrap">
                <div class="stats-toggle-row">
                    ${assistantToggleBtnHtml}
                    <button class="btn-reg-setting admin-only" onclick="showRegulationModal()">⚙️ 規定値設定</button>
                </div>
                ${legacyManageBtnHtml}
            </div>
        `;
    }

    // 通常チーム（クラウド）限定でレポート出力ボタンを表示（一般メンバーも利用可能）
    const pdfActionHtml = (currentTeamMode === 'cloud') ? `
        <div class="stats-pdf-action">
            <button class="btn-pdf-report" onclick="showPdfReportModal()">📄 シーズン総括レポート出力 (PDF / 画像)</button>
        </div>
    ` : "";

    // 1. 助っ人フィルタ
    const baseBatting = includeAssistantStats ? [...bStatsArray] : bStatsArray.filter(s => !s.isAssistant);
    const basePitching = includeAssistantStats ? [...pStatsArray] : pStatsArray.filter(s => !s.isAssistant);

    // 2. 規定未到達者の絞り込み（OFFかつ規定設定ありの場合）
    let displayBatting = [...baseBatting];
    let displayPitching = [...basePitching];
    if (!includeUnqualifiedStats) {
        if (reg.minPa > 0) {
            displayBatting = displayBatting.filter(s => s.pa >= reg.minPa);
        }
        if (reg.minOuts > 0) {
            displayPitching = displayPitching.filter(s => s.outs >= reg.minOuts);
        }
    }

    // 打撃成績の動的ソート
    displayBatting.sort((a, b) => {
        const key = battingSort.key;
        const mult = battingSort.dir === "asc" ? 1 : -1;
        let diff = 0;

        if (key === "number") {
            const aEmpty = a.number === "-";
            const bEmpty = b.number === "-";
            if (aEmpty && bEmpty) diff = 0;
            else if (aEmpty) return 1;
            else if (bEmpty) return -1;
            else diff = (parseFloat(a.number) - parseFloat(b.number)) * mult;
        } else if (key === "name") {
            diff = a.furigana.localeCompare(b.furigana, "ja") * mult;
        } else if (key === "avg" || key === "obp" || key === "ops") {
            const numKey = key + "Num";
            if (a[numKey] === -1 && b[numKey] === -1) diff = 0;
            else if (a[numKey] === -1) return 1;
            else if (b[numKey] === -1) return -1;
            else diff = (a[numKey] - b[numKey]) * mult;
        } else {
            diff = ((a[key] || 0) - (b[key] || 0)) * mult;
        }

        // 同値の場合は打率が高い順 → 打席が多い順
        if (diff !== 0) return diff;
        if (b.avgNum !== a.avgNum) return b.avgNum - a.avgNum;
        return b.pa - a.pa;
    });

    // 投手成績の動的ソート
    displayPitching.sort((a, b) => {
        const key = pitchingSort.key;
        const mult = pitchingSort.dir === "asc" ? 1 : -1;
        let diff = 0;

        if (key === "number") {
            const aEmpty = a.number === "-";
            const bEmpty = b.number === "-";
            if (aEmpty && bEmpty) diff = 0;
            else if (aEmpty) return 1;
            else if (bEmpty) return -1;
            else diff = (parseFloat(a.number) - parseFloat(b.number)) * mult;
        } else if (key === "name") {
            diff = a.furigana.localeCompare(b.furigana, "ja") * mult;
        } else if (key === "era") {
            if (a.eraNum === null && b.eraNum === null) diff = 0;
            else if (a.eraNum === null) return 1;
            else if (b.eraNum === null) return -1;
            else diff = (a.eraNum - b.eraNum) * mult;
        } else {
            diff = ((a[key] || 0) - (b[key] || 0)) * mult;
        }

        // 同値の場合は防御率が低い順 → 投球回が多い順
        if (diff !== 0) return diff;
        const eraA = a.eraNum === null ? 999 : a.eraNum;
        const eraB = b.eraNum === null ? 999 : b.eraNum;
        if (eraA !== eraB) return eraA - eraB;
        return b.outs - a.outs;
    });

    const renderSortableTh = (type, key, label, extraClass = "") => {
        const currentSort = type === "batting" ? battingSort : pitchingSort;
        const isActive = currentSort.key === key;
        const activeClass = isActive ? "active-sort" : "";
        const arrow = isActive ? (currentSort.dir === "desc" ? "▼" : "▲") : "⇅";
        return `<th class="sortable-th ${activeClass} ${extraClass}" onclick="sortStats('${type}', '${key}')">${label}<span class="sort-indicator">${arrow}</span></th>`;
    };

    const battingCols = [
        { key: "number", label: "背番" },
        { key: "name", label: "氏名", extraClass: "th-left" },
        { key: "avg", label: "打率" },
        { key: "games", label: "試合" },
        { key: "pa", label: "打席" },
        { key: "ab", label: "打数" },
        { key: "hits", label: "安打" },
        { key: "doubles", label: "二塁打" },
        { key: "triples", label: "三塁打" },
        { key: "hr", label: "本塁打" },
        { key: "rbi", label: "打点" },
        { key: "runs", label: "得点" },
        { key: "sb", label: "盗塁" },
        { key: "bb", label: "四死球" },
        { key: "sh", label: "犠打" },
        { key: "sf", label: "犠飛" },
        { key: "so", label: "三振" },
        { key: "obp", label: "出塁率" },
        { key: "ops", label: "OPS" }
    ];

    const pitchingCols = [
        { key: "number", label: "背番" },
        { key: "name", label: "氏名", extraClass: "th-left" },
        { key: "era", label: "防御率" },
        { key: "games", label: "登板" },
        { key: "outs", label: "投球回" },
        { key: "hits", label: "被安打" },
        { key: "so", label: "奪三振" },
        { key: "bb", label: "四死球" },
        { key: "er", label: "自責点" }
    ];

    let html = filterHtml + controlsHtml + pdfActionHtml;
    html += `
        <div class="stats-section-header mt-10">
            <h3 class="stats-h3">打撃成績</h3>
            <button type="button" class="btn-stats-info" onclick="showStatsTableInfoModal('batting')" aria-label="打撃成績の見方">i</button>
        </div>
    `;
    if (bStatsArray.length === 0) {
        html += `<p class="empty-text">打撃記録がありません。</p>`;
    } else if (baseBatting.length === 0) {
        html += `<p class="empty-text">表示対象の打撃記録がありません（「助っ人：含めない」ボタンを切り替えると助っ人の記録も表示されます）。</p>`;
    } else if (displayBatting.length === 0) {
        html += `<p class="empty-text">規定打席（${reg.minPa}打席以上）に到達している選手がいません。「規定未到達：含めない」ボタンを切り替えると全員表示されます。</p>`;
    } else {
        html += `
            <div id="batting-stats-table-container" class="table-container">
                <table>
                    <thead>
                        <tr>${battingCols.map(c => renderSortableTh("batting", c.key, c.label, c.extraClass || "")).join('')}</tr>
                    </thead>
                    <tbody>
                    ${displayBatting.map(s => {
                        const safeName = escapeHTML(s.name);
                        return `<tr><td>${s.number}</td><td class="td-left-bold">${safeName}</td><td class="td-highlight-green">${s.avg}</td><td>${s.games}</td><td>${s.pa}</td><td>${s.ab}</td><td>${s.hits}</td><td>${s.doubles}</td><td>${s.triples}</td><td>${s.hr}</td><td>${s.rbi}</td><td>${s.runs}</td><td>${s.sb}</td><td>${s.bb}</td><td>${s.sh}</td><td>${s.sf}</td><td>${s.so}</td><td>${s.obp}</td><td>${s.ops}</td></tr>`;
                    }).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    html += `
        <div class="stats-section-header mt-25">
            <h3 class="stats-h3">投手成績</h3>
            <button type="button" class="btn-stats-info" onclick="showStatsTableInfoModal('pitching')" aria-label="投手成績の見方">i</button>
        </div>
    `;
    if (pStatsArray.length === 0) {
        html += `<p class="empty-text">投手記録がありません。</p>`;
    } else if (basePitching.length === 0) {
        html += `<p class="empty-text">表示対象の投手記録がありません（「助っ人：含めない」ボタンを切り替えると助っ人の記録も表示されます）。</p>`;
    } else if (displayPitching.length === 0) {
        html += `<p class="empty-text">規定投球回（${reg.minIp}回以上）に到達している投手がいません。「規定未到達：含めない」ボタンを切り替えると全員表示されます。</p>`;
    } else {
        html += `
            <div id="pitching-stats-table-container" class="table-container">
                <table>
                    <thead>
                        <tr>${pitchingCols.map(c => renderSortableTh("pitching", c.key, c.label, c.extraClass || "")).join('')}</tr>
                    </thead>
                    <tbody>
                        ${displayPitching.map(s => {
                            const safeName = escapeHTML(s.name);
                            return `<tr><td>${s.number}</td><td class="td-left-bold">${safeName}</td><td class="td-highlight-blue">${s.era}</td><td>${s.games}</td><td>${s.ipDisplay}</td><td>${s.hits}</td><td>${s.so}</td><td>${s.bb}</td><td>${s.er}</td></tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }
    statsContainer.innerHTML = html;

    // 記憶しておいた横スクロール位置を復元する
    const newBattingContainer = document.getElementById('batting-stats-table-container');
    if (newBattingContainer) newBattingContainer.scrollLeft = savedBattingScrollLeft;

    const newPitchingContainer = document.getElementById('pitching-stats-table-container');
    if (newPitchingContainer) newPitchingContainer.scrollLeft = savedPitchingScrollLeft;
}

/**
 * 🌟 レポート出力共通処理（PDF / 画像PNG 選択・iPhone共有メニュー対応）
 */
let generatedReportState = null;

function clearGeneratedReportState() {
    if (generatedReportState && generatedReportState.objectUrl) {
        URL.revokeObjectURL(generatedReportState.objectUrl);
    }
    generatedReportState = null;
}

function getReportFormatSelectorHtml(defaultFormat = 'png') {
    return `
        <label>出力形式:</label>
        <div class="report-format-group">
            <label class="report-format-option">
                <input type="radio" name="report-format" value="png" class="pdf-setting-input" ${defaultFormat === 'png' ? 'checked' : ''}>
                <div class="report-format-text">
                    <span class="report-format-title">🖼️ 画像（PNG）— 毎試合のLINE共有におすすめ</span>
                    <span class="report-format-desc">LINEトーク画面にそのまま表示されるため、タップせずメンバー全員がすぐ確認できます。</span>
                </div>
            </label>
            <label class="report-format-option">
                <input type="radio" name="report-format" value="pdf" class="pdf-setting-input" ${defaultFormat === 'pdf' ? 'checked' : ''}>
                <div class="report-format-text">
                    <span class="report-format-title">📄 PDF — 印刷・納会資料など保存版におすすめ</span>
                    <span class="report-format-desc">A4横向きレイアウトで拡大しても見やすく、紙への印刷やシーズン末の配布資料に最適です。</span>
                </div>
            </label>
        </div>
    `;
}

function getSelectedReportFormat(fallback = 'png') {
    const checked = document.querySelector('input[name="report-format"]:checked');
    return checked ? checked.value : fallback;
}

async function generateReportFromPrintArea(fileNameBase, format) {
    const printArea = document.getElementById('print-report-area');
    if (!printArea) throw new Error("出力エリアが見つかりません");

    if (typeof html2canvas === 'undefined') {
        throw new Error("画像変換ライブラリの読み込みが完了していません。通信状況を確認してください。");
    }
    if (format === 'pdf' && (!window.jspdf || !window.jspdf.jsPDF)) {
        throw new Error("PDF生成ライブラリの読み込みが完了していません。通信状況を確認してください。");
    }

    printArea.classList.add('pdf-capturing');
    try {
        // 描画レイアウトが確定するまで待機
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        // HTMLを高画質キャンバス化（iOSスクロールズレ防止オプション付き）
        const fullCanvas = await html2canvas(printArea, {
            scale: 2,
            useCORS: true,
            backgroundColor: '#ffffff',
            logging: false,
            scrollX: 0,
            scrollY: 0,
            windowWidth: 1120
        });

        let blob = null;
        let fileName = "";
        let mimeType = "";

        if (format === 'png') {
            mimeType = 'image/png';
            fileName = `${fileNameBase}.png`;
            blob = await new Promise((resolve, reject) => {
                fullCanvas.toBlob(b => {
                    if (b) resolve(b);
                    else reject(new Error("PNG画像の生成に失敗しました"));
                }, 'image/png');
            });
        } else {
            mimeType = 'application/pdf';
            fileName = `${fileNameBase}.pdf`;

            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF({
                orientation: 'landscape',
                unit: 'mm',
                format: 'a4'
            });

            const pageWidthMm = pdf.internal.pageSize.getWidth();
            const pageHeightMm = pdf.internal.pageSize.getHeight();
            const marginMm = 10;
            const contentWidthMm = pageWidthMm - marginMm * 2;
            const contentHeightMm = pageHeightMm - marginMm * 2;

            const pageSliceHeightPx = Math.floor(fullCanvas.width * (contentHeightMm / contentWidthMm));
            let renderedY = 0;
            let pageIndex = 0;

            while (renderedY < fullCanvas.height) {
                const sliceHeightPx = Math.min(pageSliceHeightPx, fullCanvas.height - renderedY);
                const sliceCanvas = document.createElement('canvas');
                sliceCanvas.width = fullCanvas.width;
                sliceCanvas.height = sliceHeightPx;

                const ctx = sliceCanvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
                ctx.drawImage(
                    fullCanvas,
                    0, renderedY, fullCanvas.width, sliceHeightPx,
                    0, 0, fullCanvas.width, sliceHeightPx
                );

                const imgData = sliceCanvas.toDataURL('image/jpeg', 0.92);
                const imgHeightMm = (sliceHeightPx / fullCanvas.width) * contentWidthMm;

                if (pageIndex > 0) pdf.addPage();
                pdf.addImage(imgData, 'JPEG', marginMm, marginMm, contentWidthMm, imgHeightMm);

                renderedY += sliceHeightPx;
                pageIndex++;
            }
            blob = pdf.output('blob');
        }

        const reportFile = new File([blob], fileName, { type: mimeType });
        clearGeneratedReportState();
        generatedReportState = {
            format: format,
            blob: blob,
            file: reportFile,
            fileName: fileName,
            objectUrl: URL.createObjectURL(blob)
        };
    } finally {
        printArea.classList.remove('pdf-capturing');
        printArea.innerHTML = "";
    }
}

function showReportReadyModal() {
    if (!generatedReportState) return;
    const isPng = generatedReportState.format === 'png';
    let canShareFile = false;
    try {
        canShareFile = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [generatedReportState.file] }));
    } catch (e) {
        canShareFile = false;
    }

    const shareLabel = isPng
        ? "📤 共有・保存する（LINE / 写真 / ファイル）"
        : "📤 共有・保存する（LINE / ファイル / 印刷）";
    const downloadLabel = isPng
        ? "💾 画像を保存（ダウンロード）"
        : "💾 PDFをダウンロード";

    const shareBtnHtml = canShareFile
        ? `<button class="btn-save bg-blue" onclick="shareGeneratedReport()">${shareLabel}</button>`
        : "";

    const downloadBtnClass = canShareFile ? "btn-save bg-green" : "btn-save bg-blue";
    const previewHtml = isPng
        ? `<div class="report-preview-wrap"><img src="${generatedReportState.objectUrl}" class="report-preview-img" alt="レポートプレビュー"></div>`
        : "";

    document.getElementById('modal-title').innerText = isPng ? "レポート画像の作成完了" : "レポートPDFの作成完了";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="pdf-ready-box">
                <p class="pdf-ready-title">✅ ${isPng ? 'レポート画像（PNG）' : 'レポートPDF'}が完成しました！</p>
                <p class="pdf-ready-filename">${escapeHTML(generatedReportState.fileName)}</p>
            </div>
            ${previewHtml}
            <div class="modal-btns mt-10">
                ${shareBtnHtml}
                <button class="${downloadBtnClass}" onclick="downloadGeneratedReport()">${downloadLabel}</button>
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">閉じる</button>
            </div>
        </div>
    `;
}

async function shareGeneratedReport() {
    if (!generatedReportState) return;
    try {
        await navigator.share({
            files: [generatedReportState.file],
            title: generatedReportState.fileName
        });
    } catch (e) {
        if (e.name === 'AbortError') return;
        console.warn("共有APIエラーのためダウンロードへ切替:", e);
        downloadGeneratedReport();
    }
}

function downloadGeneratedReport() {
    if (!generatedReportState) return;
    const a = document.createElement('a');
    a.href = generatedReportState.objectUrl;
    a.download = generatedReportState.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

/**
 * 🌟 シーズン総括レポート出力（PDF / PNG）
 */
function showPdfReportModal() {
    if (currentTeamMode !== 'cloud') return;
    clearGeneratedReportState();

    const allData = calculateStatsData("all");
    if (allData.teamRecord.total === 0 && allData.bStatsArray.length === 0 && allData.pStatsArray.length === 0) {
        return alert("出力対象の成績データがありません。\n試合を「終了」にして保存するか、過去成績CSVを取り込んでください。");
    }

    const years = allData.years;
    const initialYear = (currentStatsYear === 'all' || years.includes(String(currentStatsYear))) ? currentStatsYear : 'all';
    const yearOptionsHtml = `<option value="all" ${initialYear === 'all' ? 'selected' : ''}>通算</option>` +
        years.map(y => `<option value="${y}" ${String(initialYear) === String(y) ? 'selected' : ''}>${y}年</option>`).join('');

    document.getElementById('modal-title').innerText = "シーズン総括レポート出力";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <label>出力対象:</label>
            <select id="pdf-target-year" class="pdf-setting-input" onchange="updatePdfReportModalInfo()">
                ${yearOptionsHtml}
            </select>

            <div id="pdf-modal-game-count" class="pdf-modal-info"></div>

            <div id="pdf-reg-summary" class="pdf-reg-summary"></div>
            <p class="help-text-small">※タイトル表彰欄のみチーム設定の規定値が自動適用されます（下の成績一覧は規定到達／未到達に分けて全員表示・助っ人除外）。規定設定の変更は「成績」タブの「規定値設定」から管理者のみ行えます。</p>

            ${getReportFormatSelectorHtml('png')}

            <div class="modal-btns mt-10">
                <button id="btn-generate-pdf" class="btn-save bg-blue" onclick="executePdfReport()">📄 レポートを作成する</button>
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">キャンセル</button>
            </div>
        </div>
    `;
    updatePdfReportModalInfo();
    document.getElementById('modal-overlay').style.display = 'flex';
}

function updatePdfReportModalInfo() {
    const selectEl = document.getElementById('pdf-target-year');
    if (!selectEl) return;

    const selectedYear = selectEl.value;
    const { teamRecord } = calculateStatsData(selectedYear);
    const yearLabel = selectedYear === 'all' ? '通算' : `${selectedYear}年`;
    const gameCount = teamRecord.total;
    const reg = calculateRegulationValues(gameCount);

    const countEl = document.getElementById('pdf-modal-game-count');
    if (countEl) {
        countEl.innerText = `出力対象：${yearLabel}（${gameCount}試合消化時点）`;
    }

    const summaryEl = document.getElementById('pdf-reg-summary');
    if (summaryEl) {
        summaryEl.innerHTML = `
            <strong>適用される規定条件（チーム設定）</strong><br>
            ・首位打者 / 最高OPS：${reg.paDetailLabel}<br>
            ・最優秀防御率：${reg.ipDetailLabel}
        `;
    }
}

function getAwardWinners(list, valueGetter, isHigherBetter, filterFn, formatter) {
    const candidates = list.filter(filterFn);
    if (candidates.length === 0) return null;

    let bestVal = valueGetter(candidates[0]);
    candidates.forEach(item => {
        const val = valueGetter(item);
        if (isHigherBetter ? val > bestVal : val < bestVal) {
            bestVal = val;
        }
    });

    const winners = candidates.filter(item => Math.abs(valueGetter(item) - bestVal) < 1e-9);
    return {
        names: winners.map(w => w.name),
        valueText: formatter(bestVal, winners[0])
    };
}

async function executePdfReport() {
    if (currentTeamMode !== 'cloud') return;

    const targetYear = document.getElementById('pdf-target-year')?.value || currentStatsYear;
    const format = getSelectedReportFormat('png');
    const { teamRecord, bStatsArray, pStatsArray } = calculateStatsData(targetYear);
    if (teamRecord.total === 0 && bStatsArray.length === 0 && pStatsArray.length === 0) {
        return alert("選択した出力対象に成績データがありません。");
    }

    const reg = calculateRegulationValues(teamRecord.total);
    const minPa = reg.minPa;
    const minOuts = reg.minOuts;

    const genBtn = document.getElementById('btn-generate-pdf');
    if (genBtn) {
        genBtn.disabled = true;
        genBtn.innerText = "⏳ レポートを作成中...";
    }

    const printArea = document.getElementById('print-report-area');
    if (!printArea) return;

    try {
        // 助っ人（背番号100番以上）を総括レポート・表彰の対象から除外
        const regularBatting = bStatsArray.filter(s => !s.isAssistant);
        const regularPitching = pStatsArray.filter(s => !s.isAssistant);

        const reportBatting = [...regularBatting].sort((a, b) => {
            if (a.avgNum === -1 && b.avgNum === -1) return b.pa - a.pa;
            if (a.avgNum === -1) return 1;
            if (b.avgNum === -1) return -1;
            if (b.avgNum !== a.avgNum) return b.avgNum - a.avgNum;
            return b.pa - a.pa;
        });

        const reportPitching = [...regularPitching].sort((a, b) => {
            if (a.eraNum === null && b.eraNum === null) return b.outs - a.outs;
            if (a.eraNum === null) return 1;
            if (b.eraNum === null) return -1;
            if (a.eraNum !== b.eraNum) return a.eraNum - b.eraNum;
            return b.outs - a.outs;
        });

        const awards = [
            {
                title: "👑 首位打者",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.avgNum, true, s => s.ab > 0 && s.pa >= minPa, val => formatRate(val))
            },
            {
                title: "🔥 最高OPS",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.opsNum, true, s => s.opsNum >= 0 && s.pa >= minPa, val => formatRate(val))
            },
            {
                title: "🏏 最多安打",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.hits, true, s => s.hits > 0, val => `${val}安打`)
            },
            {
                title: "🚀 本塁打王",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.hr, true, s => s.hr > 0, val => `${val}本`)
            },
            {
                title: "💥 打点王",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.rbi, true, s => s.rbi > 0, val => `${val}打点`)
            },
            {
                title: "⚡ 盗塁王",
                type: "batter",
                result: getAwardWinners(regularBatting, s => s.sb, true, s => s.sb > 0, val => `${val}盗塁`)
            },
            {
                title: "🛡️ 最優秀防御率",
                type: "pitcher",
                result: getAwardWinners(regularPitching, s => s.eraNum, false, s => s.eraNum !== null && s.outs > 0 && s.outs >= minOuts, val => val.toFixed(2))
            },
            {
                title: "💨 最多奪三振",
                type: "pitcher",
                result: getAwardWinners(regularPitching, s => s.so, true, s => s.so > 0, val => `${val}奪三振`)
            },
            {
                title: "⚾ 最多投球回",
                type: "pitcher",
                result: getAwardWinners(regularPitching, s => s.outs, true, s => s.outs > 0, (_val, sample) => `${sample.ipDisplay}回`)
            }
        ];

        const teamName = document.getElementById('team-name-input')?.value || document.getElementById('current-team-display')?.innerText || "マイチーム";
        const safeTeamName = escapeHTML(teamName);
        const yearFileTag = targetYear === 'all' ? '通算' : `${targetYear}年`;
        const reportTitle = targetYear === 'all'
            ? `通算 成績総括レポート（${teamRecord.total}試合消化時点）`
            : `${targetYear}年 シーズン総括レポート（${teamRecord.total}試合消化時点）`;

        const today = new Date();
        const dateStr = `${today.getFullYear()}/${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}`;

        const decidedGames = teamRecord.wins + teamRecord.losses;
        const winRateText = decidedGames > 0 ? formatRate(teamRecord.wins / decidedGames) : ".000";

        const awardsHtml = awards.map(a => {
            const cardClass = a.type === 'pitcher' ? 'print-award-card pitcher-award' : 'print-award-card';
            if (!a.result) {
                return `
                    <div class="${cardClass}">
                        <div class="print-award-label">${a.title}</div>
                        <div class="print-award-none">該当者なし</div>
                    </div>
                `;
            }
            const safeWinners = a.result.names.map(n => escapeHTML(n)).join(' / ');
            return `
                <div class="${cardClass}">
                    <div class="print-award-label">${a.title}</div>
                    <div class="print-award-winner">${safeWinners}</div>
                    <div class="print-award-value">${escapeHTML(a.result.valueText)}</div>
                </div>
            `;
        }).join('');

        // 打撃成績1行分のHTML生成（19列）
        const buildBattingRowHtml = s => `
            <tr>
                <td>${s.number}</td>
                <td class="print-name-cell">${escapeHTML(s.name)}</td>
                <td><strong>${s.avg}</strong></td>
                <td>${s.games}</td>
                <td>${s.pa}</td>
                <td>${s.ab}</td>
                <td>${s.hits}</td>
                <td>${s.doubles}</td>
                <td>${s.triples}</td>
                <td>${s.hr}</td>
                <td>${s.rbi}</td>
                <td>${s.runs}</td>
                <td>${s.sb}</td>
                <td>${s.bb}</td>
                <td>${s.sh}</td>
                <td>${s.sf}</td>
                <td>${s.so}</td>
                <td>${s.obp}</td>
                <td>${s.ops}</td>
            </tr>
        `;

        // 打撃成績テーブル：規定ありなら「到達者枠」「未到達者枠」に分割
        let battingTbodyHtml = "";
        if (reportBatting.length === 0) {
            battingTbodyHtml = `<tbody><tr><td colspan="19" class="print-group-empty">打撃記録がありません。</td></tr></tbody>`;
        } else if (reg.paActive && minPa > 0) {
            const qualifiedBatting = reportBatting.filter(s => s.pa >= minPa);
            const unqualifiedBatting = reportBatting.filter(s => s.pa < minPa);

            const qualifiedRows = qualifiedBatting.length > 0
                ? qualifiedBatting.map(buildBattingRowHtml).join('')
                : `<tr><td colspan="19" class="print-group-empty">該当者なし</td></tr>`;

            battingTbodyHtml += `
                <tbody>
                    <tr class="print-group-header"><td colspan="19">■ 規定打席到達（${minPa}打席以上）</td></tr>
                    ${qualifiedRows}
                </tbody>
            `;

            if (unqualifiedBatting.length > 0) {
                battingTbodyHtml += `
                    <tbody>
                        <tr class="print-group-header unqualified"><td colspan="19">■ 規定打席未到達</td></tr>
                        ${unqualifiedBatting.map(buildBattingRowHtml).join('')}
                    </tbody>
                `;
            }
        } else {
            battingTbodyHtml = `<tbody>${reportBatting.map(buildBattingRowHtml).join('')}</tbody>`;
        }

        // 投手成績1行分のHTML生成
        const buildPitchingRowHtml = s => `
            <tr>
                <td>${s.number}</td>
                <td class="print-name-cell">${escapeHTML(s.name)}</td>
                <td><strong>${s.era}</strong></td>
                <td>${s.games}</td>
                <td>${s.ipDisplay}</td>
                <td>${s.hits}</td>
                <td>${s.so}</td>
                <td>${s.bb}</td>
                <td>${s.er}</td>
            </tr>
        `;

        // 投手成績テーブル：規定ありなら「到達者枠」「未到達者枠」に分割
        let pitchingTableHtml = `<p class="print-empty-text">投手記録がありません。</p>`;
        if (reportPitching.length > 0) {
            let pitchingTbodyHtml = "";
            if (reg.ipActive && minOuts > 0) {
                const qualifiedPitching = reportPitching.filter(s => s.outs >= minOuts);
                const unqualifiedPitching = reportPitching.filter(s => s.outs < minOuts);

                const qualifiedRows = qualifiedPitching.length > 0
                    ? qualifiedPitching.map(buildPitchingRowHtml).join('')
                    : `<tr><td colspan="9" class="print-group-empty">該当者なし</td></tr>`;

                pitchingTbodyHtml += `
                    <tbody>
                        <tr class="print-group-header"><td colspan="9">■ 規定投球回到達（${reg.minIp}回以上）</td></tr>
                        ${qualifiedRows}
                    </tbody>
                `;

                if (unqualifiedPitching.length > 0) {
                    pitchingTbodyHtml += `
                        <tbody>
                            <tr class="print-group-header unqualified"><td colspan="9">■ 規定投球回未到達</td></tr>
                            ${unqualifiedPitching.map(buildPitchingRowHtml).join('')}
                        </tbody>
                    `;
                }
            } else {
                pitchingTbodyHtml = `<tbody>${reportPitching.map(buildPitchingRowHtml).join('')}</tbody>`;
            }

            pitchingTableHtml = `
                <table class="print-table pitcher-table">
                    <thead>
                        <tr>
                            <th>背番</th><th>氏名</th><th>防御率</th><th>登板</th><th>投球回</th><th>被安打</th><th>奪三振</th><th>四死球</th><th>自責点</th>
                        </tr>
                    </thead>
                    ${pitchingTbodyHtml}
                </table>
            `;
        }

        printArea.innerHTML = `
            <div class="print-header">
                <div>
                    <h1 class="print-team-name">${safeTeamName}</h1>
                    <p class="print-report-title">${reportTitle}</p>
                </div>
                <div class="print-meta">
                    <div class="print-team-record">戦績：${teamRecord.wins}勝 ${teamRecord.losses}敗 ${teamRecord.draws}分（勝率 ${winRateText}）</div>
                    <div>出力日：${dateStr}</div>
                </div>
            </div>

            <div class="print-section-title">🏆 タイトル表彰</div>
            <div class="print-awards-grid">${awardsHtml}</div>
            <p class="print-regulation-note">※規定条件：首位打者・最高OPS＝${reg.paDetailLabel} ／ 最優秀防御率＝${reg.ipDetailLabel} ／ 助っ人（背番号100番以上）は対象外</p>

            <div class="print-table-block">
                <div class="print-section-title">⚾ 打撃成績一覧</div>
                <table class="print-table print-batting-summary-table">
                    <thead>
                        <tr>
                            <th>背番</th><th>氏名</th><th>打率</th><th>試合</th><th>打席</th><th>打数</th><th>安打</th><th>二塁打</th><th>三塁打</th><th>本塁打</th><th>打点</th><th>得点</th><th>盗塁</th><th>四死球</th><th>犠打</th><th>犠飛</th><th>三振</th><th>出塁率</th><th>OPS</th>
                        </tr>
                    </thead>
                    ${battingTbodyHtml}
                </table>
            </div>

            <div class="print-table-block">
                <div class="print-section-title pitcher-title">⚾ 投手成績一覧</div>
                ${pitchingTableHtml}
            </div>
        `;

        const safeFileTeam = teamName.replace(/[\\/:*?"<>|\s]/g, '_');
        const fileNameBase = `${safeFileTeam}_${yearFileTag}_${teamRecord.total}試合消化_総括レポート`;
        await generateReportFromPrintArea(fileNameBase, format);
        showReportReadyModal();
    } catch (e) {
        console.error("総括レポート生成エラー:", e);
        alert("レポートの作成に失敗しました: " + e.message);
        if (genBtn) {
            genBtn.disabled = false;
            genBtn.innerText = "📄 レポートを作成する";
        }
    }
}

/**
 * 🌟 各試合の結果レポート出力（ハイブリッド型・ハイライト欄・PDF / PNG）
 */
function showGameReportModal(gameId) {
    if (currentTeamMode !== 'cloud') return;
    clearGeneratedReportState();

    const g = games.find(item => item.id === gameId);
    if (!g) return;

    const innings = (g.innings && g.innings.length > 0) ? g.innings : Array(9).fill().map(() => ({ us: "", them: "" }));
    const hasInningScores = innings.some(inn => inn.us !== "" || inn.them !== "");
    const totalUs = hasInningScores ? innings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0) : (g.score?.us || 0);
    const totalThem = hasInningScores ? innings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0) : (g.score?.them || 0);
    const statusText = g.isFinished ? (totalUs > totalThem ? '勝' : totalUs < totalThem ? '敗' : '分') : '未完了';

    document.getElementById('modal-title').innerText = "試合結果レポート出力";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="pdf-modal-info">
                📅 ${escapeHTML(g.date)} vs ${escapeHTML(g.opponent)}（${totalUs} - ${totalThem}・${statusText}）
            </div>

            ${getReportFormatSelectorHtml('png')}

            <label for="game-report-memo">試合ハイライト・ひとことメモ（任意）:</label>
            <textarea id="game-report-memo" class="pdf-setting-input report-memo-textarea" rows="3" placeholder="例：〇〇の逆転タイムリー！／今日のMVP：△△
（※空欄のまま作成するとレポートには表示されません）"></textarea>

            <div class="modal-btns mt-10">
                <button id="btn-generate-game-report" class="btn-save bg-blue" onclick="executeGameReport(${g.id})">📄 レポートを作成する</button>
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">キャンセル</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

async function executeGameReport(gameId) {
    if (currentTeamMode !== 'cloud') return;

    const g = games.find(item => item.id === gameId);
    if (!g) return;

    const format = getSelectedReportFormat('png');
    const memoText = (document.getElementById('game-report-memo')?.value || "").trim();

    const genBtn = document.getElementById('btn-generate-game-report');
    if (genBtn) {
        genBtn.disabled = true;
        genBtn.innerText = "⏳ レポートを作成中...";
    }

    const printArea = document.getElementById('print-report-area');
    if (!printArea) return;

    try {
        const teamName = document.getElementById('team-name-input')?.value || document.getElementById('current-team-display')?.innerText || "マイチーム";
        const safeTeamName = escapeHTML(teamName);
        const safeOpponent = escapeHTML(g.opponent || "相手チーム");
        const safeLocation = escapeHTML(g.location || "未定");

        const weatherIconMap = { "晴れ": "☀️", "曇り": "☁️", "雨": "☔" };
        const weatherIcon = weatherIconMap[g.weather] || "⚾";

        const rawInnings = (g.innings && g.innings.length > 0) ? g.innings : Array(9).fill().map(() => ({ us: "", them: "" }));
        const hasInningScores = rawInnings.some(inn => inn.us !== "" || inn.them !== "");
        const totalUs = hasInningScores ? rawInnings.reduce((sum, inn) => sum + (parseInt(inn.us) || 0), 0) : (g.score?.us || 0);
        const totalThem = hasInningScores ? rawInnings.reduce((sum, inn) => sum + (parseInt(inn.them) || 0), 0) : (g.score?.them || 0);

        let resultBadgeHtml = `<span class="print-result-badge pending">未完了</span>`;
        if (g.isFinished) {
            if (totalUs > totalThem) resultBadgeHtml = `<span class="print-result-badge win">WIN</span>`;
            else if (totalUs < totalThem) resultBadgeHtml = `<span class="print-result-badge lose">LOSE</span>`;
            else resultBadgeHtml = `<span class="print-result-badge draw">DRAW</span>`;
        }

        // スコアボードのイニング数（基本7回、8回以降にスコアか打席記録があればそこまで拡張）
        let lastFilledScoreInning = 0;
        rawInnings.forEach((inn, idx) => {
            if (inn.us !== "" || inn.them !== "") lastFilledScoreInning = idx + 1;
        });

        const lineup = g.lineup || [];
        const pitchers = g.pitchers || [];

        let maxBatInningInResults = 0;
        let teamTotalHits = 0;
        lineup.forEach(item => {
            (item.results || []).forEach(res => {
                if (!res || !res.result) return;
                maxBatInningInResults = Math.max(maxBatInningInResults, Number(res.inning) || 1);
                if (['単打', '二塁打', '三塁打', '本塁打'].includes(res.result)) {
                    teamTotalHits++;
                }
            });
        });

        const displayInningCount = Math.max(7, lastFilledScoreInning, maxBatInningInResults);

        // 相手チームの安打数（投手成績に記録があれば被安打合計を表示）
        const oppTotalHitsText = pitchers.length > 0
            ? String(pitchers.reduce((sum, item) => sum + (parseInt(item.hits) || 0), 0))
            : "-";

        const isUsBattingFirst = g.side === "先攻";
        const sbHeaderCols = [];
        const usInningCells = [];
        const themInningCells = [];
        for (let i = 0; i < displayInningCount; i++) {
            sbHeaderCols.push(`<th>${i + 1}</th>`);
            const inn = rawInnings[i] || { us: "", them: "" };
            usInningCells.push(`<td>${inn.us !== "" && inn.us !== undefined ? escapeHTML(inn.us) : ""}</td>`);
            themInningCells.push(`<td>${inn.them !== "" && inn.them !== undefined ? escapeHTML(inn.them) : ""}</td>`);
        }

        const usSbRow = `
            <tr>
                <td class="print-sb-team">${safeTeamName}（${isUsBattingFirst ? '先攻' : '後攻'}）</td>
                ${usInningCells.join('')}
                <td class="print-sb-total">${totalUs}</td>
                <td class="print-sb-hits">${teamTotalHits}</td>
            </tr>
        `;
        const themSbRow = `
            <tr>
                <td class="print-sb-team">${safeOpponent}（${isUsBattingFirst ? '後攻' : '先攻'}）</td>
                ${themInningCells.join('')}
                <td class="print-sb-total">${totalThem}</td>
                <td class="print-sb-hits">${oppTotalHitsText}</td>
            </tr>
        `;
        const sbRowsHtml = isUsBattingFirst ? (usSbRow + themSbRow) : (themSbRow + usSbRow);

        // ハイブリッド型 打撃成績テーブルの構築
        let battingTableHtml = `<p class="print-empty-text">打撃記録がありません。</p>`;
        if (lineup.length > 0) {
            const cycleMap = {};
            lineup.forEach(item => {
                const playerCycles = {};
                (item.results || []).forEach(res => {
                    if (!res || !res.result) return;
                    const inn = Number(res.inning) || 1;
                    playerCycles[inn] = (playerCycles[inn] || 0) + 1;
                });
                for (let inn in playerCycles) {
                    cycleMap[inn] = Math.max(cycleMap[inn] || 1, playerCycles[inn]);
                }
            });

            const columns = [];
            let inningHeaderHtml = "";
            for (let i = 1; i <= displayInningCount; i++) {
                const cycles = cycleMap[i] || 1;
                inningHeaderHtml += cycles > 1 ? `<th colspan="${cycles}">${i}回</th>` : `<th>${i}回</th>`;
                for (let c = 0; c < cycles; c++) {
                    columns.push({ inning: i, cycle: c });
                }
            }

            let sumAb = 0, sumHits = 0, sumRbi = 0, sumSb = 0;
            const hitTypes = ['単打', '二塁打', '三塁打', '本塁打'];
            const abTypes = ['単打', '二塁打', '三塁打', '本塁打', '三振', '内野ゴロ', '内野フライ', '外野フライ', 'エラー出塁'];

            const battingRowsHtml = lineup.map((item, idx) => {
                const player = players.find(p => String(p.id) === String(item.playerId));
                const pName = player ? player.name : "不明";
                const results = (item.results || []).filter(r => r && r.result);

                let ab = 0, hits = 0, rbi = 0, sb = 0;
                results.forEach(res => {
                    if (abTypes.includes(res.result)) ab++;
                    if (hitTypes.includes(res.result)) hits++;
                    rbi += (Number(res.rbi) || 0);
                    sb += (Number(res.steal) || 0);
                });
                sumAb += ab;
                sumHits += hits;
                sumRbi += rbi;
                sumSb += sb;

                const inningCellsHtml = columns.map(col => {
                    const atBatsInInn = results.filter(r => (Number(r.inning) || 1) === col.inning);
                    const resData = atBatsInInn[col.cycle];
                    if (!resData) {
                        return `<td class="print-ab-cell"></td>`;
                    }
                    let cellClass = "print-ab-cell";
                    if (resData.result === '本塁打') cellClass += " print-hr-cell";
                    else if (hitTypes.includes(resData.result)) cellClass += " print-hit-cell";

                    const rbiHtml = resData.rbi > 0 ? `<span class="print-ab-sub rbi">${resData.rbi}打点</span>` : "";
                    const runHtml = resData.runs > 0 ? `<span class="print-ab-sub run">生還</span>` : "";
                    const stealHtml = resData.steal > 0 ? `<span class="print-ab-sub steal">${resData.steal}盗</span>` : "";

                    return `<td class="${cellClass}">${escapeHTML(resData.result)}${rbiHtml}${runHtml}${stealHtml}</td>`;
                }).join('');

                return `
                    <tr>
                        <td>${idx + 1}</td>
                        <td>${escapeHTML(item.position || "-")}</td>
                        <td class="print-name-cell">${escapeHTML(pName)}</td>
                        ${inningCellsHtml}
                        <td class="print-summary-col">${ab}-${hits}</td>
                        <td class="print-summary-col">${rbi}</td>
                        <td class="print-summary-col">${sb}</td>
                    </tr>
                `;
            }).join('');

            battingTableHtml = `
                <table class="print-table print-hybrid-table">
                    <thead>
                        <tr>
                            <th>順</th>
                            <th>守</th>
                            <th>氏名</th>
                            ${inningHeaderHtml}
                            <th>打数-安打</th>
                            <th>打点</th>
                            <th>盗塁</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${battingRowsHtml}
                        <tr class="print-total-row">
                            <td colspan="${3 + columns.length}" class="print-name-cell">チーム合計</td>
                            <td>${sumAb}-${sumHits}</td>
                            <td>${sumRbi}</td>
                            <td>${sumSb}</td>
                        </tr>
                    </tbody>
                </table>
            `;
        }

        // 投手リレー成績テーブルの構築
        let pitcherTableHtml = `<p class="print-empty-text">投手記録がありません。</p>`;
        if (pitchers.length > 0) {
            let totalOuts = 0, totalPHits = 0, totalSo = 0, totalBb = 0, totalEr = 0;

            const pitcherRowsHtml = pitchers.map((item, idx) => {
                const player = players.find(p => String(p.id) === String(item.playerId));
                const pName = player ? player.name : "不明";
                const outs = (parseInt(item.innings) || 0) * 3 + (parseInt(item.outs) || 0);
                const innFull = Math.floor(outs / 3);
                const innRem = outs % 3;
                const ipDisplay = innRem > 0 ? `${innFull} ${innRem}/3` : `${innFull}`;
                const pHits = parseInt(item.hits) || 0;
                const pSo = parseInt(item.so) || 0;
                const pBb = parseInt(item.bb) || 0;
                const pEr = parseInt(item.er) || 0;

                totalOuts += outs;
                totalPHits += pHits;
                totalSo += pSo;
                totalBb += pBb;
                totalEr += pEr;

                return `
                    <tr>
                        <td>${idx + 1}</td>
                        <td class="print-name-cell">${escapeHTML(pName)}</td>
                        <td>${ipDisplay}</td>
                        <td>${pHits}</td>
                        <td>${pSo}</td>
                        <td>${pBb}</td>
                        <td>${pEr}</td>
                    </tr>
                `;
            }).join('');

            const totalInnFull = Math.floor(totalOuts / 3);
            const totalInnRem = totalOuts % 3;
            const totalIpDisplay = totalInnRem > 0 ? `${totalInnFull} ${totalInnRem}/3` : `${totalInnFull}`;

            pitcherTableHtml = `
                <table class="print-table pitcher-table">
                    <thead>
                        <tr>
                            <th>順</th><th>投手名</th><th>投球回</th><th>被安打</th><th>奪三振</th><th>四死球</th><th>自責点</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pitcherRowsHtml}
                        <tr class="print-total-row">
                            <td colspan="2" class="print-name-cell">投手陣 合計</td>
                            <td>${totalIpDisplay}</td>
                            <td>${totalPHits}</td>
                            <td>${totalSo}</td>
                            <td>${totalBb}</td>
                            <td>${totalEr}</td>
                        </tr>
                    </tbody>
                </table>
            `;
        }

        // 試合ハイライト欄（入力があるときのみ表示）
        const highlightHtml = memoText ? `
            <div class="print-highlight-box">
                <p class="print-highlight-title">📝 試合ハイライト・メモ</p>
                <p class="print-highlight-body">${escapeHTML(memoText).replace(/\r?\n/g, '<br>')}</p>
            </div>
        ` : "";

        const today = new Date();
        const dateStr = `${today.getFullYear()}/${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}`;

        printArea.innerHTML = `
            <div class="print-header">
                <div>
                    <h1 class="print-team-name">${safeTeamName} 試合結果レポート</h1>
                    <p class="print-game-submeta">📅 ${escapeHTML(g.date)} ／ vs ${safeOpponent} ／ 🏟️ ${safeLocation} ／ ${weatherIcon} ${escapeHTML(g.weather || "")}</p>
                </div>
                <div class="print-meta">
                    <div class="print-game-score-wrap">
                        <span class="print-game-score-main">${totalUs} - ${totalThem}</span>
                        ${resultBadgeHtml}
                    </div>
                    <div>出力日：${dateStr}</div>
                </div>
            </div>

            <div class="print-table-block">
                <div class="print-section-title">📊 イニングスコアボード</div>
                <table class="print-scoreboard-table">
                    <thead>
                        <tr>
                            <th>チーム</th>
                            ${sbHeaderCols.join('')}
                            <th>計 (R)</th>
                            <th>安打 (H)</th>
                        </tr>
                    </thead>
                    <tbody>${sbRowsHtml}</tbody>
                </table>
            </div>

            <div class="print-table-block">
                <div class="print-section-title">⚾ 打撃成績（打席経過・個人成績）</div>
                ${battingTableHtml}
            </div>

            <div class="print-table-block">
                <div class="print-section-title pitcher-title">⚾ 投手リレー成績</div>
                ${pitcherTableHtml}
            </div>

            ${highlightHtml}
        `;

        const safeFileTeam = teamName.replace(/[\\/:*?"<>|\s]/g, '_');
        const safeFileOpp = (g.opponent || "相手").replace(/[\\/:*?"<>|\s]/g, '_');
        const fileNameBase = `${g.date}_${safeFileTeam}_vs_${safeFileOpp}_試合結果`;
        await generateReportFromPrintArea(fileNameBase, format);
        showReportReadyModal();
    } catch (e) {
        console.error("試合結果レポート生成エラー:", e);
        alert("試合結果レポートの作成に失敗しました: " + e.message);
        if (genBtn) {
            genBtn.disabled = false;
            genBtn.innerText = "📄 レポートを作成する";
        }
    }
}

function closeModal() {
    const modal = document.getElementById('modal-overlay');
    if (modal) modal.style.display = 'none';
    clearGeneratedReportState();
    currentEditingPlayerId = null;
    currentGameForScore = null;
}

function jumpToScoreBoard(gameId) {
    if (document.getElementById('pitcher-wrapper')) {
        if (isCurrentUserAdmin()) {
            const filtered = tempPitchers.filter(item => item.playerId !== "");
            currentGameForScore.pitchers = filtered;
            saveAndRefreshGames();
        }
    }

    showScoreInputModal(gameId);
}

/**
 * 🌟 チュートリアル（テストチーム）自動生成・操作機能（ローカルストレージに保存）
 */
function createTestTeam(isSilent = false) {
    if (!isSilent) {
        if (!confirm("お試し用のテストチームを生成しますか？\n（データはあなたの端末にのみ保存され、クラウドには送信されません）")) return;
    }

    const baseTime = Date.now();
    const dummyPlayersData = [
        { name: "山田 太郎", furigana: "ヤマダ タロウ", number: "1", side: "右投右打", mainPos: "P", subPos: [], status: "現役" },
        { name: "佐藤 健太", furigana: "サトウ ケンタ", number: "2", side: "右投右打", mainPos: "C", subPos: [], status: "現役" },
        { name: "鈴木 大輔", furigana: "スズキ ダイスケ", number: "3", side: "右投左打", mainPos: "1B", subPos: [], status: "現役" },
        { name: "高橋 一輝", furigana: "タカハシ カズキ", number: "4", side: "右投右打", mainPos: "2B", subPos: [], status: "現役" },
        { name: "伊藤 翔太", furigana: "イトウ ショウタ", number: "5", side: "右投右打", mainPos: "3B", subPos: [], status: "現役" },
        { name: "渡辺 拓海", furigana: "ワタナベ タクミ", number: "6", side: "右投左打", mainPos: "SS", subPos: [], status: "現役" },
        { name: "中村 陽向", furigana: "ナカムラ ヒナタ", number: "7", side: "左投左打", mainPos: "LF", subPos: [], status: "現役" },
        { name: "小林 蒼空", furigana: "コバヤシ ソラ", number: "8", side: "右投右打", mainPos: "CF", subPos: [], status: "現役" },
        { name: "加藤 蓮", furigana: "カトウ レン", number: "9", side: "左投左打", mainPos: "RF", subPos: [], status: "現役" },
        { name: "吉田 陸", furigana: "ヨシダ リク", number: "10", side: "右投右打", mainPos: "P", subPos: ["1B"], status: "現役" },
        { name: "山田 涼平", furigana: "ヤマダ リョウヘイ", number: "11", side: "右投右打", mainPos: "C", subPos: ["OF"], status: "現役" },
        { name: "佐々木 樹", furigana: "ササキ イツキ", number: "12", side: "右投左打", mainPos: "DH", subPos: [], status: "現役" },
        { name: "山口 湊", furigana: "ヤマグチ ミナト", number: "13", side: "右投右打", mainPos: "1B", subPos: ["3B"], status: "現役" },
        { name: "松本 直樹", furigana: "マツモト ナオキ", number: "14", side: "左投左打", mainPos: "P", subPos: [], status: "OB・OG" },
        { name: "井上 修", furigana: "イノウエ オサム", number: "15", side: "右投右打", mainPos: "CF", subPos: [], status: "活動休止中" }
    ];

    const formattedPlayers = dummyPlayersData.map((p, index) => {
        return {
            id: (baseTime + index).toString() + Math.random().toString(36).substring(2, 9),
            number: p.number,
            pastNumbers: [],
            name: p.name,
            furigana: p.furigana,
            side: p.side,
            mainPos: p.mainPos,
            subPos: p.subPos,
            status: p.status,
            stats: { avg: ".000", hits: 0, ab: 0 }
        };
    });

    const localUid = getCurrentUid();
    const testTeamData = {
        team_name: `テスト`,
        manager_name: "監督ダミー",
        captain_name: "主将ダミー",
        reg_pa_mode: "none",
        reg_pa_mult: 0,
        reg_pa_fixed: 0,
        reg_ip_mode: "none",
        reg_ip_mult: 0,
        reg_ip_fixed: 0,
        owner: localUid,
        members: [localUid],
        admins: [localUid],
        players: formattedPlayers,
        games: [],
        legacyStats: createEmptyLegacyStats()
    };

    localStorage.setItem(TEST_TEAM_KEY, JSON.stringify(testTeamData));

    if (!isSilent) {
        alert("お試しチームを作成しました！\nまずは選手一覧を開いてみてください。");
    }
    loadUserTeams();
}

// ローカルテストチームを開く処理
function selectLocalTestTeam() {
    currentTeamMode = 'tutorial';
    currentTeamId = 'local-test-team';
    includeUnqualifiedStats = false;
    includeAssistantStats = false;
    const localUid = getCurrentUid();

    const localDataStr = localStorage.getItem(TEST_TEAM_KEY);
    if (!localDataStr) return;
    const data = JSON.parse(localDataStr);

    // 未ログイン時に作ったデータをログイン後に開いた場合でも、GM/管理者ロールがそのまま効くよう補正
    const savedAdmins = data.admins || [];
    if (savedAdmins.length > 0 && !savedAdmins.includes(localUid)) {
        data.admins = [localUid];
        if (data.owner !== "dummy_owner") {
            data.owner = localUid;
        }
        localStorage.setItem(TEST_TEAM_KEY, JSON.stringify(data));
    }

    currentTeamAdmins = data.admins || [];

    document.getElementById('current-team-display').innerText = data.team_name;
    const idDisplay = document.getElementById('team-id-display');
    if (idDisplay) {
        idDisplay.innerHTML = `<span class="team-id-text">お試しモード</span><br><span class="team-id-subtext">(他端末との共有はされません)</span>`;
    }

    const appScreen = document.getElementById('main-app-screen');
    const modalOverlay = document.getElementById('modal-overlay');
    const manageBtn = document.getElementById('manage-members-btn');
    const roleSimulator = document.getElementById('local-role-simulator');
    const inviteCard = document.getElementById('invite-id-card');

    if (roleSimulator) roleSimulator.classList.remove('hidden');
    if (inviteCard) inviteCard.classList.add('hidden');
    updateTrialBanner();

    if (currentTeamAdmins.includes(localUid)) {
        appScreen.classList.remove('viewer-mode');
        modalOverlay.classList.remove('viewer-mode');
        if (manageBtn) {
            if (data.owner === localUid) manageBtn.classList.remove('hidden');
            else manageBtn.classList.add('hidden');
        }
    } else {
        appScreen.classList.add('viewer-mode');
        modalOverlay.classList.add('viewer-mode');
        if (manageBtn) manageBtn.classList.add('hidden');
    }

    players = data.players || [];
    games = data.games || [];
    const teamNameEl = document.getElementById('team-name-input');
    const managerEl = document.getElementById('manager-name-input');
    const captainEl = document.getElementById('captain-name-input');
    if (teamNameEl) {
        teamNameEl.value = data.team_name;
        teamNameEl.defaultValue = teamNameEl.value;
    }
    if (managerEl) {
        managerEl.value = data.manager_name || "";
        managerEl.defaultValue = managerEl.value;
    }
    if (captainEl) {
        captainEl.value = data.captain_name || "";
        captainEl.defaultValue = captainEl.value;
    }
    syncRegulationState(data);
    legacyStats = normalizeLegacyStats(data.legacyStats);

    if (currentGameForScore) {
        const updatedGame = games.find(g => g.id === currentGameForScore.id);
        if (updatedGame) {
            currentGameForScore = updatedGame;
        }
    }

    renderPlayerList();
    renderGameList();
    updateTeamRecord();
    renderStatsPage();
    showScreen('main-app-screen');
}

function deleteLocalTestTeam() {
    if (!confirm("お試し用のテストチームを削除しますか？\n（選手情報・成績データなど、すべて完全に消去されます）")) return;
    localStorage.removeItem(TEST_TEAM_KEY);
    loadUserTeams();
}

function changeLocalRole(role) {
    const localDataStr = localStorage.getItem(TEST_TEAM_KEY);
    if (!localDataStr) return;
    const data = JSON.parse(localDataStr);

    const localUid = getCurrentUid();

    if (role === 'GM') {
        data.owner = localUid;
        data.admins = [localUid];
        alert("あなたの権限を「GM（最高権限）」に変更しました。\nすべての編集や削除が可能です。");
    } else if (role === 'Admin') {
        data.owner = "dummy_owner";
        data.admins = [localUid];
        alert("あなたの権限を「管理者」に変更しました。\n編集は可能ですが、メンバー管理など一部操作が制限されます。");
    } else if (role === 'Member') {
        data.owner = "dummy_owner";
        data.admins = [];
        alert("あなたの権限を「閲覧のみ（一般メンバー）」に変更しました。\nスコアの閲覧のみ可能で、追加・編集ボタンは非表示（または無効化）になります。");
    }

    localStorage.setItem(TEST_TEAM_KEY, JSON.stringify(data));
    selectLocalTestTeam();
}

/**
 * 🌟 過去成績（CSV）インポート・管理機能
 */
function normalizePlayerNameKey(name) {
    return String(name || "").replace(/[\s\u3000]+/g, "").trim();
}

function formatPlayerNameFromCsv(name) {
    return String(name || "").trim().replace(/\u3000+/g, " ").replace(/\s+/g, " ");
}

function toHalfWidthNumberString(val) {
    return String(val ?? "")
        .trim()
        .replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
        .replace(/,/g, "");
}

function parseNonNegativeInt(val) {
    const cleaned = toHalfWidthNumberString(val);
    if (cleaned === "") return 0;
    const n = parseInt(cleaned, 10);
    return isNaN(n) || n < 0 ? 0 : n;
}

// UTF-8（BOM付き含む）または Shift-JIS（Excel保存）を自動判定して読み込む
async function readCsvFileText(file) {
    const buffer = await file.arrayBuffer();
    let text = "";
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch (e) {
        text = new TextDecoder("shift-jis").decode(buffer);
    }
    return text.replace(/^\uFEFF/, "");
}

// 引用符・改行に対応したCSVパーサー
function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const next = text[i + 1];

        if (inQuotes) {
            if (ch === '"' && next === '"') {
                field += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                field += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                row.push(field.trim());
                field = "";
            } else if (ch === '\r' && next === '\n') {
                row.push(field.trim());
                rows.push(row);
                row = [];
                field = "";
                i++;
            } else if (ch === '\n' || ch === '\r') {
                row.push(field.trim());
                rows.push(row);
                row = [];
                field = "";
            } else {
                field += ch;
            }
        }
    }
    if (field.length > 0 || row.length > 0) {
        row.push(field.trim());
        rows.push(row);
    }
    return rows.filter(r => r.some(cell => cell !== ""));
}

// 名簿照合（未登録なら「活動休止中」として自動登録）
function findOrCreateLegacyPlayer(rawName, createdNames) {
    const formattedName = formatPlayerNameFromCsv(rawName);
    const key = normalizePlayerNameKey(formattedName);
    if (!key) return null;

    let existing = players.find(p => normalizePlayerNameKey(p.name) === key);
    if (existing) return existing;

    const uniqueId = Date.now().toString() + Math.random().toString(36).substring(2, 9);
    const newPlayer = {
        id: uniqueId,
        number: "無",
        pastNumbers: [],
        name: formattedName,
        furigana: "",
        side: "右投右打",
        mainPos: "DH",
        subPos: [],
        status: "活動休止中",
        stats: { avg: ".000", hits: 0, ab: 0 }
    };
    players.push(newPlayer);
    createdNames.push(formattedName);
    return newPlayer;
}

async function saveLegacyStatsAndPlayers() {
    renderPlayerList();
    updateTeamRecord();
    renderStatsPage();

    const updatePayload = {
        players: players,
        legacyStats: legacyStats
    };

    if (currentTeamMode === 'tutorial') {
        updateLocalTeamFields(TEST_TEAM_KEY, updatePayload);
        return;
    }
    if (currentTeamMode === 'trial') {
        updateLocalTeamFields(TRIAL_TEAM_KEY, updatePayload);
        return;
    }
    if (currentTeamId && currentTeamMode === 'cloud') {
        await db.collection("teams").doc(currentTeamId).update(updatePayload);
    }
}

function getLegacyYearsList() {
    const yearSet = new Set();
    Object.keys(legacyStats.teamRecords || {}).forEach(y => yearSet.add(String(y)));
    (legacyStats.batting || []).forEach(item => { if (item.year) yearSet.add(String(item.year)); });
    (legacyStats.pitching || []).forEach(item => { if (item.year) yearSet.add(String(item.year)); });
    return [...yearSet].sort((a, b) => b - a);
}

function showLegacyImportModal() {
    if (!checkAdmin()) return;

    const legacyYears = getLegacyYearsList();
    const recordCount = Object.keys(legacyStats.teamRecords || {}).length;
    const batCount = (legacyStats.batting || []).length;
    const pitchCount = (legacyStats.pitching || []).length;

    const yearsText = legacyYears.length > 0 ? legacyYears.map(y => `${y}年`).join(" / ") : "まだ登録されていません";

    const deleteSectionHtml = legacyYears.length > 0 ? `
        <div class="legacy-delete-box">
            <p class="legacy-delete-title">🗑️ 取り込み済み過去データの削除</p>
            <div class="flex-gap-8">
                <select id="legacy-delete-year" class="flex-1">
                    ${legacyYears.map(y => `<option value="${y}">${y}年の過去データ</option>`).join('')}
                </select>
                <button type="button" class="btn-small-action bg-danger" onclick="deleteLegacyStatsByYear()">この年を削除</button>
            </div>
            <button type="button" class="btn-small-action bg-gray w-100 mt-5" onclick="deleteAllLegacyStats()">すべての過去データを削除</button>
            <p class="help-text-small">※削除しても、自動追加された選手名簿（活動休止中）は残ります。</p>
        </div>
    ` : "";

    document.getElementById('modal-title').innerText = "過去成績インポート / 管理";
    document.getElementById('modal-body').innerHTML = `
        <div class="edit-form">
            <div class="legacy-status-box">
                <strong>現在の取り込み状況</strong><br>
                ・登録年度：${escapeHTML(yearsText)}<br>
                ・年間チーム戦績：${recordCount}年分 ／ 打撃：${batCount}件 ／ 投手：${pitchCount}件
            </div>

            <div class="legacy-section-box">
                <p class="legacy-section-title">① 入力用テンプレートCSVをダウンロード</p>
                <p class="help-text-small">GoogleスプレッドシートやExcelで開き、過去データを入力してCSV形式で書き出してください。</p>
                <div class="legacy-template-btns">
                    <button type="button" class="btn-template-dl" onclick="downloadLegacyTemplateCsv('team')">📄 年間チーム戦績テンプレート (CSV)</button>
                    <button type="button" class="btn-template-dl" onclick="downloadLegacyTemplateCsv('batting')">🏏 打撃成績テンプレート (CSV)</button>
                    <button type="button" class="btn-template-dl" onclick="downloadLegacyTemplateCsv('pitching')">⚾ 投手成績テンプレート (CSV)</button>
                </div>
            </div>

            <div class="legacy-section-box">
                <p class="legacy-section-title">② CSVファイルを読み込む</p>
                <label for="legacy-import-type">取り込むデータの種類:</label>
                <select id="legacy-import-type">
                    <option value="team">年間チーム戦績（年度, 勝, 敗, 分）</option>
                    <option value="batting">打撃成績（年度, 氏名, 試合〜三振）</option>
                    <option value="pitching">投手成績（年度, 氏名, 登板〜自責点）</option>
                </select>

                <label for="legacy-csv-file">CSVファイルを選択:</label>
                <input type="file" id="legacy-csv-file" class="legacy-file-input" accept=".csv,text/csv">
                <p class="help-text-small">
                    ※同じ年度を再読み込みすると、その年度の過去データのみ上書きされます。<br>
                    ※名簿にない選手名は自動で「活動休止中」として登録されます。
                </p>
                <button type="button" class="btn-save bg-blue" onclick="importLegacyCsv()">📥 CSVを取り込む</button>
            </div>

            ${deleteSectionHtml}

            <div class="modal-btns mt-10">
                <button class="btn-edit-mode bg-gray" onclick="closeModal()">閉じる</button>
            </div>
        </div>
    `;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function downloadLegacyTemplateCsv(type) {
    let fileName = "";
    let csvBody = "";

    if (type === 'team') {
        fileName = "過去成績テンプレート_年間チーム戦績.csv";
        csvBody = [
            "年度,勝,敗,分",
            "2024,7,4,1",
            "2025,8,3,0"
        ].join("\r\n");
    } else if (type === 'batting') {
        fileName = "過去成績テンプレート_打撃成績.csv";
        csvBody = [
            "年度,氏名,試合,打席,打数,安打,二塁打,三塁打,本塁打,打点,得点,盗塁,四死球,犠打,犠飛,三振",
            "2025,山田 太郎,10,32,27,10,2,1,1,6,7,3,3,1,1,5"
        ].join("\r\n");
    } else if (type === 'pitching') {
        fileName = "過去成績テンプレート_投手成績.csv";
        csvBody = [
            "年度,氏名,登板,投球回,端数アウト,被安打,奪三振,四死球,自責点",
            "2025,山田 太郎,6,15,1,12,14,5,4"
        ].join("\r\n");
    } else {
        return;
    }

    // Excel / スプレッドシートで文字化けしないBOM付きUTF-8で出力
    const blob = new Blob(["\uFEFF" + csvBody], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importLegacyCsv() {
    if (!checkAdmin()) return;

    const type = document.getElementById('legacy-import-type')?.value;
    const fileInput = document.getElementById('legacy-csv-file');
    const file = fileInput && fileInput.files ? fileInput.files[0] : null;
    if (!file) return alert("取り込むCSVファイルを選択してください。");

    try {
        const text = await readCsvFileText(file);
        const rows = parseCsvRows(text);
        if (rows.length === 0) return alert("CSVファイルが空です。");

        // 1行目の先頭セルが4桁数字でなければヘッダー行とみなしてスキップ
        const firstCol = toHalfWidthNumberString(rows[0][0]);
        const dataRows = /^\d{4}$/.test(firstCol) ? rows : rows.slice(1);
        if (dataRows.length === 0) return alert("取り込むデータ行がありません。");

        const targetYears = new Set();
        const createdNames = [];

        if (type === 'team') {
            const parsedRecords = {};
            for (let i = 0; i < dataRows.length; i++) {
                const r = dataRows[i];
                const year = toHalfWidthNumberString(r[0]);
                if (!/^\d{4}$/.test(year)) {
                    return alert(`${i + 1}行目の年度「${r[0] || ''}」が正しくありません（半角4桁で入力してください）。`);
                }
                parsedRecords[year] = {
                    wins: parseNonNegativeInt(r[1]),
                    losses: parseNonNegativeInt(r[2]),
                    draws: parseNonNegativeInt(r[3])
                };
                targetYears.add(year);
            }

            if (!confirm(`年間チーム戦績 ${targetYears.size}年分（${[...targetYears].sort().join(', ')}年）を取り込みます。\n同じ年度の既存過去戦績は上書きされます。よろしいですか？`)) {
                return;
            }

            Object.entries(parsedRecords).forEach(([y, rec]) => {
                legacyStats.teamRecords[y] = rec;
            });

            await saveLegacyStatsAndPlayers();
            alert(`年間チーム戦績（${targetYears.size}年分）を取り込みました！`);
            showLegacyImportModal();
            return;
        }

        if (type === 'batting') {
            const parsedItems = [];
            for (let i = 0; i < dataRows.length; i++) {
                const r = dataRows[i];
                const year = toHalfWidthNumberString(r[0]);
                const rawName = r[1] || "";
                if (!/^\d{4}$/.test(year)) {
                    return alert(`${i + 1}行目の年度「${r[0] || ''}」が正しくありません（半角4桁で入力してください）。`);
                }
                if (!normalizePlayerNameKey(rawName)) {
                    return alert(`${i + 1}行目の氏名が空欄です。`);
                }
                targetYears.add(year);
                parsedItems.push({
                    year: year,
                    rawName: rawName,
                    games: parseNonNegativeInt(r[2]),
                    pa: parseNonNegativeInt(r[3]),
                    ab: parseNonNegativeInt(r[4]),
                    hits: parseNonNegativeInt(r[5]),
                    doubles: parseNonNegativeInt(r[6]),
                    triples: parseNonNegativeInt(r[7]),
                    hr: parseNonNegativeInt(r[8]),
                    rbi: parseNonNegativeInt(r[9]),
                    runs: parseNonNegativeInt(r[10]),
                    sb: parseNonNegativeInt(r[11]),
                    bb: parseNonNegativeInt(r[12]),
                    sh: parseNonNegativeInt(r[13]),
                    sf: parseNonNegativeInt(r[14]),
                    so: parseNonNegativeInt(r[15])
                });
            }

            if (!confirm(`打撃成績 ${parsedItems.length}件（対象年：${[...targetYears].sort().join(', ')}年）を取り込みます。\n同じ年度の既存過去打撃データは上書きされます。よろしいですか？`)) {
                return;
            }

            const newEntries = [];
            parsedItems.forEach(item => {
                const player = findOrCreateLegacyPlayer(item.rawName, createdNames);
                if (!player) return;
                newEntries.push({
                    year: item.year,
                    playerId: String(player.id),
                    games: item.games,
                    pa: item.pa,
                    ab: item.ab,
                    hits: item.hits,
                    doubles: item.doubles,
                    triples: item.triples,
                    hr: item.hr,
                    rbi: item.rbi,
                    runs: item.runs,
                    sb: item.sb,
                    bb: item.bb,
                    sh: item.sh,
                    sf: item.sf,
                    so: item.so
                });
            });

            // 対象年度の既存過去打撃データを差し替え
            legacyStats.batting = (legacyStats.batting || []).filter(b => !targetYears.has(String(b.year)));
            legacyStats.batting.push(...newEntries);

            await saveLegacyStatsAndPlayers();
            const addedMsg = createdNames.length > 0
                ? `\n\n【「活動休止中」として自動登録した選手（${createdNames.length}名）】\n${createdNames.join(' / ')}`
                : "";
            alert(`打撃成績 ${newEntries.length}件を取り込みました！${addedMsg}`);
            showLegacyImportModal();
            return;
        }

        if (type === 'pitching') {
            const parsedItems = [];
            for (let i = 0; i < dataRows.length; i++) {
                const r = dataRows[i];
                const year = toHalfWidthNumberString(r[0]);
                const rawName = r[1] || "";
                if (!/^\d{4}$/.test(year)) {
                    return alert(`${i + 1}行目の年度「${r[0] || ''}」が正しくありません（半角4桁で入力してください）。`);
                }
                if (!normalizePlayerNameKey(rawName)) {
                    return alert(`${i + 1}行目の氏名が空欄です。`);
                }
                targetYears.add(year);
                const innings = parseNonNegativeInt(r[3]);
                const remOuts = parseNonNegativeInt(r[4]);
                parsedItems.push({
                    year: year,
                    rawName: rawName,
                    games: parseNonNegativeInt(r[2]),
                    outs: innings * 3 + remOuts,
                    hits: parseNonNegativeInt(r[5]),
                    so: parseNonNegativeInt(r[6]),
                    bb: parseNonNegativeInt(r[7]),
                    er: parseNonNegativeInt(r[8])
                });
            }

            if (!confirm(`投手成績 ${parsedItems.length}件（対象年：${[...targetYears].sort().join(', ')}年）を取り込みます。\n同じ年度の既存過去投手データは上書きされます。よろしいですか？`)) {
                return;
            }

            const newEntries = [];
            parsedItems.forEach(item => {
                const player = findOrCreateLegacyPlayer(item.rawName, createdNames);
                if (!player) return;
                newEntries.push({
                    year: item.year,
                    playerId: String(player.id),
                    games: item.games,
                    outs: item.outs,
                    hits: item.hits,
                    so: item.so,
                    bb: item.bb,
                    er: item.er
                });
            });

            // 対象年度の既存過去投手データを差し替え
            legacyStats.pitching = (legacyStats.pitching || []).filter(p => !targetYears.has(String(p.year)));
            legacyStats.pitching.push(...newEntries);

            await saveLegacyStatsAndPlayers();
            const addedMsg = createdNames.length > 0
                ? `\n\n【「活動休止中」として自動登録した選手（${createdNames.length}名）】\n${createdNames.join(' / ')}`
                : "";
            alert(`投手成績 ${newEntries.length}件を取り込みました！${addedMsg}`);
            showLegacyImportModal();
        }
    } catch (e) {
        console.error("過去成績CSV取り込みエラー:", e);
        alert("CSVの取り込み中にエラーが発生しました: " + e.message);
    }
}

async function deleteLegacyStatsByYear() {
    if (!checkAdmin()) return;
    const year = document.getElementById('legacy-delete-year')?.value;
    if (!year) return;
    if (!confirm(`${year}年の過去データ（年間チーム戦績・打撃・投手）をすべて削除しますか？\n（※アプリで登録した通常の試合データや選手名簿は消えません）`)) return;

    try {
        if (legacyStats.teamRecords) delete legacyStats.teamRecords[year];
        legacyStats.batting = (legacyStats.batting || []).filter(b => String(b.year) !== String(year));
        legacyStats.pitching = (legacyStats.pitching || []).filter(p => String(p.year) !== String(year));
        await saveLegacyStatsAndPlayers();
        alert(`${year}年の過去データを削除しました。`);
        showLegacyImportModal();
    } catch (e) {
        console.error("過去データ削除エラー:", e);
        alert("削除に失敗しました: " + e.message);
    }
}

async function deleteAllLegacyStats() {
    if (!checkAdmin()) return;
    if (!confirm("取り込み済みの過去データをすべて削除しますか？\n（※アプリで登録した通常の試合データや選手名簿は消えません）")) return;

    try {
        legacyStats = createEmptyLegacyStats();
        await saveLegacyStatsAndPlayers();
        alert("すべての過去データを削除しました。");
        showLegacyImportModal();
    } catch (e) {
        console.error("過去データ全削除エラー:", e);
        alert("削除に失敗しました: " + e.message);
    }
}
