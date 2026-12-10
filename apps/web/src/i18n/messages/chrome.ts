import type { MessageCatalog } from "./types";

/** The sidebar footer, the empty start screen, and the language control itself. */
export const CHROME_MESSAGES: MessageCatalog = {
  "Cycle transcript view": {
    ko: "대화 표시 모드 전환",
    ja: "会話の表示モードを切り替え",
    "zh-CN": "切换对话显示模式",
    es: "Cambiar la vista de la conversación",
  },
  "Could not save transcript view": {
    ko: "대화 표시 모드를 저장하지 못했습니다",
    ja: "会話の表示モードを保存できませんでした",
    "zh-CN": "无法保存对话显示模式",
    es: "No se pudo guardar la vista de la conversación",
  },
  Settings: { ko: "설정", ja: "設定", "zh-CN": "设置", es: "Configuración" },
  "Mobile connections are off. Allowing them lets paired phones reach this computer through a relay or Tailscale Serve. OOP will restart once.":
    {
      ko: "모바일 연결이 꺼져 있습니다. 허용하면 페어링된 휴대폰이 릴레이 또는 Tailscale Serve를 통해 이 컴퓨터에 접속할 수 있습니다. OOP가 한 번 재시작됩니다.",
      ja: "モバイル接続はオフです。許可すると、ペアリング済みのスマートフォンがリレーまたはTailscale Serve経由でこのコンピューターに接続できます。OOPが一度再起動します。",
      "zh-CN":
        "手机连接已关闭。允许后，已配对的手机可以通过中继或 Tailscale Serve 访问此计算机。OOP 将重启一次。",
      es: "Las conexiones móviles están desactivadas. Al permitirlas, los teléfonos vinculados podrán acceder a este equipo mediante un relé o Tailscale Serve. OOP se reiniciará una vez.",
    },
  "Remote access is on, but no relay or Tailscale Serve address is set up yet. Set up a relay below, or turn on Tailscale Serve or direct access on your network in Settings → Connections.":
    {
      ko: "원격 접속은 켜져 있지만 릴레이나 Tailscale Serve 주소가 아직 설정되지 않았습니다. 아래에서 릴레이를 설정하거나, 설정 → 연결에서 Tailscale Serve 또는 같은 네트워크 직접 접속을 켜세요.",
      ja: "リモートアクセスはオンですが、リレーまたはTailscale Serveのアドレスがまだ設定されていません。下でリレーを設定するか、設定 → 接続でTailscale Serveまたは同一ネットワークでの直接アクセスをオンにしてください。",
      "zh-CN":
        "远程访问已开启，但尚未设置中继或 Tailscale Serve 地址。请在下方设置中继，或在“设置 → 连接”中开启 Tailscale Serve 或同一网络直连。",
      es: "El acceso remoto está activado, pero aún no hay una dirección de relé o Tailscale Serve. Configura un relé abajo, o activa Tailscale Serve o el acceso directo en tu red en Ajustes → Conexiones.",
    },
  "Restarting…": {
    ko: "재시작 중…",
    ja: "再起動中…",
    "zh-CN": "正在重启…",
    es: "Reiniciando…",
  },
  "Allow mobile connections": {
    ko: "모바일 연결 허용",
    ja: "モバイル接続を許可",
    "zh-CN": "允许手机连接",
    es: "Permitir conexiones móviles",
  },
  "Connect mobile": {
    ko: "모바일 연결",
    ja: "モバイルを接続",
    "zh-CN": "连接手机",
    es: "Conectar móvil",
  },
  "Pull Requests": {
    ko: "풀 리퀘스트",
    ja: "プルリクエスト",
    "zh-CN": "拉取请求",
    es: "Pull requests",
  },
  Usage: { ko: "사용량", ja: "使用量", "zh-CN": "用量", es: "Uso" },
  Back: { ko: "뒤로", ja: "戻る", "zh-CN": "返回", es: "Atrás" },
  Language: { ko: "언어", ja: "言語", "zh-CN": "语言", es: "Idioma" },
  "The language of the interface, and of the menu bar in the desktop app.": {
    ko: "화면과 데스크톱 앱 메뉴바의 언어입니다.",
    ja: "画面と、デスクトップアプリのメニューバーの言語です。",
    "zh-CN": "界面以及桌面应用菜单栏的语言。",
    es: "El idioma de la interfaz y, en la app de escritorio, de la barra de menús.",
  },
  System: { ko: "시스템", ja: "システム", "zh-CN": "跟随系统", es: "Sistema" },
  "Could not change language": {
    ko: "언어를 바꾸지 못했습니다",
    ja: "言語を変更できませんでした",
    "zh-CN": "无法更改语言",
    es: "No se pudo cambiar el idioma",
  },
  "Language change failed.": {
    ko: "언어 변경에 실패했습니다.",
    ja: "言語の変更に失敗しました。",
    "zh-CN": "语言更改失败。",
    es: "No se pudo cambiar el idioma.",
  },
  "What should we work on?": {
    ko: "무엇을 작업할까요?",
    ja: "何に取り組みますか？",
    "zh-CN": "我们要做什么？",
    es: "¿En qué trabajamos?",
  },
  "Add a project to start your first thread.": {
    ko: "프로젝트를 추가해 첫 스레드를 시작하세요.",
    ja: "プロジェクトを追加して最初のスレッドを始めましょう。",
    "zh-CN": "添加项目以开始你的第一个会话。",
    es: "Agrega un proyecto para empezar tu primer hilo.",
  },
  "Add project": {
    ko: "프로젝트 추가",
    ja: "プロジェクトを追加",
    "zh-CN": "添加项目",
    es: "Agregar proyecto",
  },
  "Search threads": {
    ko: "스레드 검색",
    ja: "スレッドを検索",
    "zh-CN": "搜索会话",
    es: "Buscar hilos",
  },
  "Clear thread search": {
    ko: "스레드 검색 지우기",
    ja: "スレッド検索をクリア",
    "zh-CN": "清除会话搜索",
    es: "Borrar búsqueda de hilos",
  },
  "New thread": { ko: "새 스레드", ja: "新しいスレッド", "zh-CN": "新建会话", es: "Nuevo hilo" },
  "New thread ({shortcut})": {
    ko: "새 스레드 ({shortcut})",
    ja: "新しいスレッド ({shortcut})",
    "zh-CN": "新建会话 ({shortcut})",
    es: "Nuevo hilo ({shortcut})",
  },
  "New thread in current project: Shift+click": {
    ko: "현재 프로젝트에 새 스레드: Shift+클릭",
    ja: "現在のプロジェクトに新しいスレッド: Shift+クリック",
    "zh-CN": "在当前项目中新建会话：Shift+点击",
    es: "Nuevo hilo en el proyecto actual: Mayús+clic",
  },
  "What's new": {
    ko: "새로운 기능",
    ja: "新機能",
    "zh-CN": "新功能",
    es: "Novedades",
  },
  "What's new in OOP {version}": {
    ko: "OOP {version}의 새로운 기능",
    ja: "OOP {version} の新機能",
    "zh-CN": "OOP {version} 的新功能",
    es: "Novedades de OOP {version}",
  },
  Current: { ko: "현재 버전", ja: "現在のバージョン", "zh-CN": "当前版本", es: "Actual" },
  "See all updates": {
    ko: "모든 업데이트 보기",
    ja: "すべての更新を見る",
    "zh-CN": "查看所有更新",
    es: "Ver todas las novedades",
  },
  New: { ko: "새 소식", ja: "新着", "zh-CN": "新内容", es: "Nuevo" },
};
