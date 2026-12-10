import type { MessageCatalog } from "./types";

/** Suggestions: what a view-and-suggest device sends and what the owner's session decides on. */
export const PROPOSALS_MESSAGES: MessageCatalog = {
  // Access tier and pairing
  Suggest: {
    ko: "보기·제안",
    ja: "閲覧・提案",
    "zh-CN": "查看并建议",
    es: "Ver y sugerir",
  },
  "Can read and suggest messages, which need approval on the computer": {
    ko: "읽기와 메시지 제안 가능, 제안은 이 컴퓨터에서 승인해야 함",
    ja: "閲覧とメッセージの提案ができます。提案はこのコンピューターで承認が必要です",
    "zh-CN": "可查看并建议消息，建议需在这台电脑上批准",
    es: "Puede leer y sugerir mensajes; las sugerencias se aprueban en el ordenador",
  },
  "This device can only suggest messages. Answer the agent on the computer itself.": {
    ko: "이 기기는 메시지를 제안만 할 수 있습니다. 에이전트에게 답하는 일은 컴퓨터에서 하세요.",
    ja: "このデバイスはメッセージの提案のみ可能です。エージェントへの返答はコンピューター本体で行ってください。",
    "zh-CN": "此设备只能建议消息。请在电脑上回复智能体。",
    es: "Este dispositivo solo puede sugerir mensajes. Responde al agente en el propio ordenador.",
  },
  "This device can only suggest messages. Use Send suggestion; it runs once it is approved on the computer.":
    {
      ko: "이 기기는 메시지를 제안만 할 수 있습니다. ‘제안 보내기’를 쓰세요. 컴퓨터에서 승인하면 실행됩니다.",
      ja: "このデバイスはメッセージの提案のみ可能です。「提案を送信」を使ってください。コンピューターで承認されると実行されます。",
      "zh-CN": "此设备只能建议消息。请使用“发送建议”，在电脑上批准后才会执行。",
      es: "Este dispositivo solo puede sugerir mensajes. Usa «Enviar sugerencia»; se ejecuta cuando se aprueba en el ordenador.",
    },
  "This device can only suggest messages in existing threads, not start new ones.": {
    ko: "이 기기는 기존 스레드에 메시지를 제안만 할 수 있고, 새 스레드는 만들 수 없습니다.",
    ja: "このデバイスは既存のスレッドへの提案のみ可能で、新しいスレッドは作成できません。",
    "zh-CN": "此设备只能在现有对话中建议消息，不能新建对话。",
    es: "Este dispositivo solo puede sugerir mensajes en hilos existentes, no crear hilos nuevos.",
  },
  "Client label": {
    ko: "기기 이름",
    ja: "クライアント名",
    "zh-CN": "客户端名称",
    es: "Nombre del cliente",
  },
  "View and suggest": {
    ko: "보기·제안",
    ja: "閲覧・提案",
    "zh-CN": "查看并建议",
    es: "Ver y sugerir",
  },
  "Name this device. The name is shown beside every suggestion it makes.": {
    ko: "기기 이름을 입력하세요. 이 기기가 보내는 모든 제안 옆에 이 이름이 표시됩니다.",
    ja: "デバイス名を入力してください。このデバイスの提案すべてに名前が表示されます。",
    "zh-CN": "请为此设备命名。该名称会显示在它发出的每条建议旁。",
    es: "Pon un nombre a este dispositivo. Se muestra junto a cada sugerencia que haga.",
  },
  "A device that suggests messages cannot run threads itself, so this does not apply.": {
    ko: "메시지를 제안하는 기기는 스레드를 직접 실행할 수 없으므로 해당되지 않습니다.",
    ja: "メッセージを提案するデバイスはスレッドを自分で実行できないため、この設定は適用されません。",
    "zh-CN": "建议消息的设备无法自行运行对话，因此此项不适用。",
    es: "Un dispositivo que sugiere mensajes no puede ejecutar hilos por sí mismo, así que esto no se aplica.",
  },
  "This device can see threads and suggest messages. A suggestion runs only after you approve it on this computer, so a lost or stolen device cannot run anything here. It can still read what it could already see.":
    {
      ko: "이 기기는 스레드를 보고 메시지를 제안할 수 있습니다. 제안은 이 컴퓨터에서 승인해야만 실행되므로, 기기를 잃어버리거나 도난당해도 여기서 아무것도 실행시킬 수 없습니다. 다만 이미 볼 수 있던 내용은 계속 읽을 수 있습니다.",
      ja: "このデバイスはスレッドを閲覧しメッセージを提案できます。提案はこのコンピューターで承認した後にのみ実行されるため、紛失や盗難にあっても、ここで何も実行させることはできません。ただし、すでに閲覧できた内容は引き続き読めます。",
      "zh-CN":
        "此设备可以查看对话并建议消息。建议只有在这台电脑上批准后才会执行，因此设备丢失或被盗也无法在这里运行任何内容。但它仍可读取已能看到的内容。",
      es: "Este dispositivo puede ver hilos y sugerir mensajes. Una sugerencia solo se ejecuta cuando la apruebas en este ordenador, así que un dispositivo perdido o robado no puede ejecutar nada aquí. Aun así, puede seguir leyendo lo que ya veía.",
    },

  // Sidebar
  Suggestion: {
    ko: "제안",
    ja: "提案",
    "zh-CN": "建议",
    es: "Sugerencia",
  },

  // Alerts
  "Suggestion received": {
    ko: "제안이 도착했습니다",
    ja: "提案が届きました",
    "zh-CN": "收到建议",
    es: "Sugerencia recibida",
  },
  "From {device}": {
    ko: "{device}에서 보냄",
    ja: "{device} から",
    "zh-CN": "来自 {device}",
    es: "De {device}",
  },

  // Owner's cards
  "Suggestions from other devices": {
    ko: "다른 기기의 제안",
    ja: "他のデバイスからの提案",
    "zh-CN": "来自其他设备的建议",
    es: "Sugerencias de otros dispositivos",
  },
  "Suggestion from another device": {
    ko: "다른 기기에서 온 제안",
    ja: "別のデバイスからの提案",
    "zh-CN": "来自另一台设备的建议",
    es: "Sugerencia de otro dispositivo",
  },
  "This text was written on a remote device, not by you. If you approve it, the agent will act on it as if you had typed it here.":
    {
      ko: "이 글은 당신이 아니라 원격 기기에서 작성했습니다. 승인하면 에이전트가 당신이 여기서 입력한 것처럼 이 지시대로 움직입니다.",
      ja: "このテキストはあなたではなく、リモートデバイスで書かれたものです。承認すると、エージェントはあなたがここで入力したかのようにこの指示に従って動きます。",
      "zh-CN": "此文本由远程设备撰写，并非出自你手。批准后，智能体会像你在这里输入的一样按其行事。",
      es: "Este texto lo escribió un dispositivo remoto, no tú. Si lo apruebas, el agente actuará según él como si lo hubieras escrito aquí.",
    },
  "{device}, paired on {pairedAt}. Sent {sentAt}.": {
    ko: "{device} · {pairedAt}에 페어링됨 · {sentAt}에 보냄",
    ja: "{device}、{pairedAt} にペアリング。{sentAt} に送信。",
    "zh-CN": "{device}，于 {pairedAt} 配对。发送于 {sentAt}。",
    es: "{device}, emparejado el {pairedAt}. Enviada el {sentAt}.",
  },
  "Text of the suggestion": {
    ko: "제안 내용",
    ja: "提案の内容",
    "zh-CN": "建议内容",
    es: "Texto de la sugerencia",
  },
  "Mixed alphabets in one word": {
    ko: "한 단어에 섞인 문자 체계",
    ja: "1つの単語に混在する文字体系",
    "zh-CN": "同一单词中混用多种字母表",
    es: "Alfabetos mezclados en una palabra",
  },
  "These words mix letters from different alphabets, which can make a word look like another one:":
    {
      ko: "다음 단어에는 서로 다른 문자 체계의 글자가 섞여 있어, 다른 단어처럼 보이게 할 수 있습니다:",
      ja: "次の単語には異なる文字体系の文字が混在しており、別の単語に見せかけることができます:",
      "zh-CN": "以下单词混用了不同字母表的字母，可能让它看起来像另一个单词：",
      es: "Estas palabras mezclan letras de distintos alfabetos, lo que puede hacer que parezcan otra palabra:",
    },
  "The agent is working or waiting on you. Approve this once it is idle.": {
    ko: "에이전트가 작업 중이거나 당신의 응답을 기다리고 있습니다. 쉬고 있을 때 승인하세요.",
    ja: "エージェントは作業中、またはあなたの応答を待っています。待機状態になってから承認してください。",
    "zh-CN": "智能体正在工作或在等你回应。请在它空闲后再批准。",
    es: "El agente está trabajando o esperándote. Aprueba esto cuando esté libre.",
  },
  "Approve suggestion": {
    ko: "제안 승인",
    ja: "提案を承認",
    "zh-CN": "批准建议",
    es: "Aprobar sugerencia",
  },
  Reject: {
    ko: "거절",
    ja: "却下",
    "zh-CN": "拒绝",
    es: "Rechazar",
  },
  "Edit and send": {
    ko: "고쳐서 보내기",
    ja: "編集して送信",
    "zh-CN": "修改后发送",
    es: "Editar y enviar",
  },
  "Starting…": {
    ko: "시작하는 중…",
    ja: "開始中…",
    "zh-CN": "正在启动…",
    es: "Iniciando…",
  },
  "Runs in this thread's mode: {mode}": {
    ko: "이 스레드의 권한 모드로 실행됩니다: {mode}",
    ja: "このスレッドのモードで実行されます: {mode}",
    "zh-CN": "将在此对话的模式下运行：{mode}",
    es: "Se ejecuta en el modo de este hilo: {mode}",
  },
  "Could not approve the suggestion": {
    ko: "제안을 승인하지 못했습니다",
    ja: "提案を承認できませんでした",
    "zh-CN": "无法批准建议",
    es: "No se pudo aprobar la sugerencia",
  },
  "Could not reject the suggestion": {
    ko: "제안을 거절하지 못했습니다",
    ja: "提案を却下できませんでした",
    "zh-CN": "无法拒绝建议",
    es: "No se pudo rechazar la sugerencia",
  },
  "Could not copy the suggestion to the composer": {
    ko: "제안을 입력창에 복사하지 못했습니다",
    ja: "提案を入力欄にコピーできませんでした",
    "zh-CN": "无法将建议复制到输入框",
    es: "No se pudo copiar la sugerencia al cuadro de texto",
  },
  "The request failed.": {
    ko: "요청에 실패했습니다.",
    ja: "リクエストに失敗しました。",
    "zh-CN": "请求失败。",
    es: "La solicitud falló.",
  },

  // Suggesting device
  "Your suggestions": {
    ko: "내가 보낸 제안",
    ja: "あなたの提案",
    "zh-CN": "你的建议",
    es: "Tus sugerencias",
  },
  "Waiting for approval on the computer": {
    ko: "컴퓨터에서 승인을 기다리는 중",
    ja: "コンピューターでの承認待ち",
    "zh-CN": "等待在电脑上批准",
    es: "Esperando aprobación en el ordenador",
  },
  "Approved, the agent is starting": {
    ko: "승인됨, 에이전트가 시작하는 중",
    ja: "承認済み、エージェントが開始中",
    "zh-CN": "已批准，智能体正在启动",
    es: "Aprobada, el agente está iniciando",
  },
  Approved: {
    ko: "승인됨",
    ja: "承認済み",
    "zh-CN": "已批准",
    es: "Aprobada",
  },
  Rejected: {
    ko: "거절됨",
    ja: "却下されました",
    "zh-CN": "已拒绝",
    es: "Rechazada",
  },
  Withdrawn: {
    ko: "철회됨",
    ja: "取り下げ済み",
    "zh-CN": "已撤回",
    es: "Retirada",
  },
  Withdraw: {
    ko: "철회",
    ja: "取り下げ",
    "zh-CN": "撤回",
    es: "Retirar",
  },
  "Suggest a message": {
    ko: "메시지 제안",
    ja: "メッセージを提案",
    "zh-CN": "建议消息",
    es: "Sugerir un mensaje",
  },
  "Suggest a message. It runs only after it is approved on the computer.": {
    ko: "메시지를 제안하세요. 컴퓨터에서 승인해야만 실행됩니다.",
    ja: "メッセージを提案してください。コンピューターで承認された後にのみ実行されます。",
    "zh-CN": "建议一条消息。只有在电脑上批准后才会执行。",
    es: "Sugiere un mensaje. Solo se ejecuta cuando se aprueba en el ordenador.",
  },
  "The suggestion waits on the computer. Nothing runs until someone there approves it.": {
    ko: "제안은 컴퓨터에서 대기합니다. 그곳에서 승인하기 전에는 아무것도 실행되지 않습니다.",
    ja: "提案はコンピューターで待機します。そこで承認されるまで何も実行されません。",
    "zh-CN": "建议会在电脑上等待。在那边有人批准之前不会执行任何内容。",
    es: "La sugerencia espera en el ordenador. No se ejecuta nada hasta que alguien la apruebe allí.",
  },
  "Send suggestion": {
    ko: "제안 보내기",
    ja: "提案を送信",
    "zh-CN": "发送建议",
    es: "Enviar sugerencia",
  },
  "Could not send the suggestion.": {
    ko: "제안을 보내지 못했습니다.",
    ja: "提案を送信できませんでした。",
    "zh-CN": "无法发送建议。",
    es: "No se pudo enviar la sugerencia.",
  },
  "Could not withdraw the suggestion": {
    ko: "제안을 철회하지 못했습니다",
    ja: "提案を取り下げられませんでした",
    "zh-CN": "无法撤回建议",
    es: "No se pudo retirar la sugerencia",
  },

  // Why a draft cannot be sent
  "Write a message to suggest.": {
    ko: "제안할 메시지를 입력하세요.",
    ja: "提案するメッセージを入力してください。",
    "zh-CN": "请输入要建议的消息。",
    es: "Escribe un mensaje para sugerir.",
  },
  "A suggestion can be at most 4,000 characters.": {
    ko: "제안은 최대 4,000자까지 쓸 수 있습니다.",
    ja: "提案は最大 4,000 文字までです。",
    "zh-CN": "建议最多 4,000 个字符。",
    es: "Una sugerencia puede tener como máximo 4.000 caracteres.",
  },
  "The text contains a control character.": {
    ko: "제어 문자가 들어 있습니다.",
    ja: "制御文字が含まれています。",
    "zh-CN": "文本包含控制字符。",
    es: "El texto contiene un carácter de control.",
  },
  "The text contains an invisible character.": {
    ko: "보이지 않는 문자가 들어 있습니다.",
    ja: "見えない文字が含まれています。",
    "zh-CN": "文本包含不可见字符。",
    es: "El texto contiene un carácter invisible.",
  },
  "The text contains a character that has no visible form.": {
    ko: "눈에 보이는 모양이 없는 문자가 들어 있습니다.",
    ja: "表示されない形の文字が含まれています。",
    "zh-CN": "文本包含没有可见形状的字符。",
    es: "El texto contiene un carácter sin forma visible.",
  },
  "The text contains a broken character.": {
    ko: "깨진 문자가 들어 있습니다.",
    ja: "壊れた文字が含まれています。",
    "zh-CN": "文本包含损坏的字符。",
    es: "El texto contiene un carácter dañado.",
  },
  "The text contains an emoji variation selector, so some emoji can't be used.": {
    ko: "이모지 변형 선택자가 들어 있어 일부 이모지는 쓸 수 없습니다.",
    ja: "絵文字の異体字セレクターが含まれているため、一部の絵文字は使えません。",
    "zh-CN": "文本包含表情符号变体选择符，因此部分表情符号无法使用。",
    es: "El texto contiene un selector de variación de emoji, por lo que algunos emojis no se pueden usar.",
  },
  "The text contains a line separator other than a normal line break.": {
    ko: "일반 줄바꿈이 아닌 줄 구분 문자가 들어 있습니다.",
    ja: "通常の改行ではない行区切り文字が含まれています。",
    "zh-CN": "文本包含非普通换行的行分隔符。",
    es: "El texto contiene un separador de línea distinto de un salto de línea normal.",
  },
  "The text contains a special space. Use a normal space.": {
    ko: "특수 공백이 들어 있습니다. 일반 공백을 쓰세요.",
    ja: "特殊なスペースが含まれています。通常のスペースを使ってください。",
    "zh-CN": "文本包含特殊空格。请使用普通空格。",
    es: "El texto contiene un espacio especial. Usa un espacio normal.",
  },
  "The text stacks too many combining marks on one character.": {
    ko: "한 글자에 결합 기호가 너무 많이 쌓여 있습니다.",
    ja: "1文字に結合記号が多く重なっています。",
    "zh-CN": "单个字符上叠加了过多组合标记。",
    es: "El texto apila demasiadas marcas combinatorias en un carácter.",
  },
  "No line can start with / or !, and the text can't start with a currency symbol such as $.": {
    ko: "어떤 줄도 / 나 ! 로 시작할 수 없고, 글 전체도 $ 같은 통화 기호로 시작할 수 없습니다.",
    ja: "どの行も / や ! で始められず、テキスト全体も $ などの通貨記号で始められません。",
    "zh-CN": "任何一行都不能以 / 或 ! 开头，文本也不能以 $ 等货币符号开头。",
    es: "Ninguna línea puede empezar por / o !, y el texto no puede empezar por un símbolo de moneda como $.",
  },
  "The text contains a character that can't be shown.": {
    ko: "표시할 수 없는 문자가 들어 있습니다.",
    ja: "表示できない文字が含まれています。",
    "zh-CN": "文本包含无法显示的字符。",
    es: "El texto contiene un carácter que no se puede mostrar.",
  },
  "The text contains a character that is not drawn.": {
    ko: "화면에 그려지지 않는 문자가 들어 있습니다.",
    ja: "描画されない文字が含まれています。",
    "zh-CN": "文本包含不会被绘制的字符。",
    es: "El texto contiene un carácter que no se dibuja.",
  },
  "The text has more than one blank line in a row.": {
    ko: "빈 줄이 연속으로 두 줄 이상 있습니다.",
    ja: "空行が2行以上連続しています。",
    "zh-CN": "文本中有连续多个空行。",
    es: "El texto tiene más de una línea en blanco seguida.",
  },
  "The text has a long run of spaces or tabs.": {
    ko: "공백이나 탭이 길게 이어져 있습니다.",
    ja: "スペースやタブが長く続いています。",
    "zh-CN": "文本中有一长串空格或制表符。",
    es: "El texto tiene una larga serie de espacios o tabuladores.",
  },
  "A suggestion can't contain a skill mention such as $name.": {
    ko: "제안에는 $이름 같은 스킬 호출을 넣을 수 없습니다.",
    ja: "提案には $name のようなスキルの呼び出しを含められません。",
    "zh-CN": "建议中不能包含 $name 这样的技能调用。",
    es: "Una sugerencia no puede contener una mención de habilidad como $name.",
  },
  "A suggestion can't contain a file mention such as @path.": {
    ko: "제안에는 @경로 같은 파일 멘션을 넣을 수 없습니다.",
    ja: "提案には @path のようなファイルのメンションを含められません。",
    "zh-CN": "建议中不能包含 @path 这样的文件提及。",
    es: "Una sugerencia no puede contener una mención de archivo como @ruta.",
  },
  "A suggestion can't contain an attached-context reference such as t3-context:// or <t3_context>.":
    {
      ko: "제안에는 t3-context:// 나 <t3_context> 같은 첨부 컨텍스트 참조를 넣을 수 없습니다.",
      ja: "提案には t3-context:// や <t3_context> のような添付コンテキストの参照を含められません。",
      "zh-CN": "建议中不能包含 t3-context:// 或 <t3_context> 这样的附加上下文引用。",
      es: "Una sugerencia no puede contener una referencia de contexto adjunto como t3-context:// o <t3_context>.",
    },

  // What the server refused
  "The server does not accept this text.": {
    ko: "서버가 이 글을 받아들이지 않습니다.",
    ja: "サーバーはこのテキストを受け付けません。",
    "zh-CN": "服务器不接受此文本。",
    es: "El servidor no acepta este texto.",
  },
  "This thread can't take suggestions. It may be archived or deleted.": {
    ko: "이 스레드는 제안을 받을 수 없습니다. 보관됐거나 삭제됐을 수 있습니다.",
    ja: "このスレッドは提案を受け付けられません。アーカイブまたは削除された可能性があります。",
    "zh-CN": "此对话无法接收建议，可能已归档或删除。",
    es: "Este hilo no admite sugerencias. Puede estar archivado o eliminado.",
  },
  "5 suggestions from this device are already waiting. Wait for a decision or withdraw one.": {
    ko: "이 기기가 보낸 제안 5개가 이미 대기 중입니다. 결정을 기다리거나 하나를 철회하세요.",
    ja: "このデバイスの提案がすでに5件待機中です。判断を待つか、1件取り下げてください。",
    "zh-CN": "此设备已有 5 条建议在等待。请等待处理或撤回其中一条。",
    es: "Ya hay 5 sugerencias de este dispositivo en espera. Espera una decisión o retira una.",
  },
  "This device has already made 20 suggestions in the last hour. Try again later.": {
    ko: "이 기기는 지난 1시간 동안 이미 제안을 20번 보냈습니다. 나중에 다시 시도하세요.",
    ja: "このデバイスは過去1時間にすでに20件の提案を送りました。しばらくしてからお試しください。",
    "zh-CN": "此设备在过去一小时内已发送 20 条建议。请稍后再试。",
    es: "Este dispositivo ya ha hecho 20 sugerencias en la última hora. Inténtalo más tarde.",
  },
  "This suggestion no longer exists.": {
    ko: "이 제안은 더 이상 없습니다.",
    ja: "この提案はもう存在しません。",
    "zh-CN": "此建议已不存在。",
    es: "Esta sugerencia ya no existe.",
  },
  "Only the device that made a suggestion can withdraw it.": {
    ko: "제안을 보낸 기기만 철회할 수 있습니다.",
    ja: "提案を取り下げられるのは、それを送ったデバイスだけです。",
    "zh-CN": "只有发出建议的设备才能撤回它。",
    es: "Solo el dispositivo que hizo la sugerencia puede retirarla.",
  },
  "This suggestion was already handled.": {
    ko: "이 제안은 이미 처리됐습니다.",
    ja: "この提案はすでに処理されています。",
    "zh-CN": "此建议已处理。",
    es: "Esta sugerencia ya se gestionó.",
  },
  "This suggestion belongs to another thread.": {
    ko: "이 제안은 다른 스레드의 것입니다.",
    ja: "この提案は別のスレッドのものです。",
    "zh-CN": "此建议属于另一个对话。",
    es: "Esta sugerencia pertenece a otro hilo.",
  },
  "The agent is working. Try again once it has finished.": {
    ko: "에이전트가 일하는 중입니다. 끝난 뒤 다시 시도하세요.",
    ja: "エージェントが作業中です。終わってからもう一度お試しください。",
    "zh-CN": "智能体正在工作。请在它完成后重试。",
    es: "El agente está trabajando. Inténtalo de nuevo cuando termine.",
  },
  "The thread's mode changed since you looked. Read the suggestion again before approving.": {
    ko: "보신 뒤로 스레드의 모드가 바뀌었습니다. 승인하기 전에 제안을 다시 확인하세요.",
    ja: "確認後にスレッドのモードが変わりました。承認する前に提案をもう一度確認してください。",
    "zh-CN": "自你查看后，对话的模式已更改。批准前请再次阅读建议。",
    es: "El modo del hilo cambió desde que lo viste. Lee la sugerencia de nuevo antes de aprobarla.",
  },
  "This session is limited and can't approve a suggestion for a thread in this mode.": {
    ko: "이 세션은 권한이 제한돼 있어 이 모드의 스레드에 대한 제안을 승인할 수 없습니다.",
    ja: "このセッションは制限されているため、このモードのスレッドへの提案は承認できません。",
    "zh-CN": "此会话权限受限，无法批准处于此模式的对话的建议。",
    es: "Esta sesión está limitada y no puede aprobar una sugerencia para un hilo en este modo.",
  },
  "The agent could not start from this suggestion. Check the thread and try again.": {
    ko: "이 제안으로 에이전트를 시작하지 못했습니다. 스레드를 확인하고 다시 시도하세요.",
    ja: "この提案ではエージェントを開始できませんでした。スレッドを確認してもう一度お試しください。",
    "zh-CN": "无法根据此建议启动智能体。请检查对话后重试。",
    es: "El agente no pudo iniciarse con esta sugerencia. Revisa el hilo e inténtalo de nuevo.",
  },
  "The device that made this suggestion was revoked, so the suggestion was withdrawn.": {
    ko: "이 제안을 보낸 기기의 접근이 취소되어 제안이 철회됐습니다.",
    ja: "この提案を送ったデバイスが取り消されたため、提案は取り下げられました。",
    "zh-CN": "发出此建议的设备已被撤销，建议已被撤回。",
    es: "El dispositivo que hizo esta sugerencia fue revocado, así que la sugerencia se retiró.",
  },
  "The assistant's reply is no longer waiting. It may already have been read, or the errand ended.":
    {
      ko: "비서의 답이 더는 대기 중이 아닙니다. 이미 읽혔거나 심부름이 끝났을 수 있습니다.",
      ja: "アシスタントの返信はもう待機していません。すでに読まれたか、依頼が終了した可能性があります。",
      "zh-CN": "助手的回复已不再等待处理，可能已被读取，或该委托已结束。",
      es: "La respuesta del asistente ya no está en espera. Puede que ya se haya leído o que el encargo haya terminado.",
    },
  // Assistant replies waiting on a thread
  "Assistant reply: {account}": {
    ko: "비서의 답: {account}",
    ja: "アシスタントの返信: {account}",
    "zh-CN": "助手的回复：{account}",
    es: "Respuesta del asistente: {account}",
  },
  "If you approve, the agent reads this reply and continues the work with this thread's permissions. The agent reads only the replies that have arrived so far; a later reply needs your approval again. The reply is not shown here.":
    {
      ko: "승인하면 에이전트가 이 답을 읽고 이 스레드의 권한으로 이어서 작업합니다. 에이전트는 지금까지 도착한 답만 읽습니다. 뒤에 오는 답은 다시 승인을 받습니다. 답의 내용은 여기에 표시되지 않습니다.",
      ja: "承認すると、エージェントはこの返信を読み、このスレッドの権限で作業を続けます。エージェントが読むのは、ここまでに届いた返信だけです。その後に届く返信は、改めて承認が必要です。返信の内容はここには表示されません。",
      "zh-CN":
        "批准后，智能体会读取这条回复，并以此对话的权限继续工作。智能体只读取目前已到达的回复；之后到达的回复需要再次批准。回复内容不会显示在这里。",
      es: "Si lo apruebas, el agente lee esta respuesta y continúa el trabajo con los permisos de este hilo. El agente solo lee las respuestas llegadas hasta ahora; una respuesta posterior necesita tu aprobación de nuevo. La respuesta no se muestra aquí.",
    },
  "A newer reply arrived. Check the assistant inbox again, then approve.": {
    ko: "더 새로운 답이 도착했습니다. 비서 수신함에서 다시 확인한 뒤 승인하세요.",
    ja: "新しい返信が届きました。アシスタントの受信トレイでもう一度確認してから承認してください。",
    "zh-CN": "有更新的回复到达。请在助手收件箱中重新查看后再批准。",
    es: "Llegó una respuesta más reciente. Revisa de nuevo la bandeja del asistente y luego aprueba.",
  },
  "Approve reply": {
    ko: "답 승인",
    ja: "返信を承認",
    "zh-CN": "批准回复",
    es: "Aprobar respuesta",
  },
  "Waiting since {sentAt}.": {
    ko: "{sentAt}부터 대기 중",
    ja: "{sentAt} から待機中。",
    "zh-CN": "自 {sentAt} 起等待中。",
    es: "En espera desde {sentAt}.",
  },
  "View in inbox": {
    ko: "수신함에서 보기",
    ja: "受信箱で見る",
    "zh-CN": "在收件箱中查看",
    es: "Ver en la bandeja",
  },
  "Assistant reply waiting": {
    ko: "비서의 답이 대기 중",
    ja: "アシスタントの返信が待機中",
    "zh-CN": "助手的回复等待处理",
    es: "Respuesta del asistente en espera",
  },
  "Suggestions are unavailable right now. Try again in a moment.": {
    ko: "지금은 제안을 쓸 수 없습니다. 잠시 후 다시 시도하세요.",
    ja: "現在、提案は利用できません。しばらくしてからお試しください。",
    "zh-CN": "建议功能暂时不可用。请稍后重试。",
    es: "Las sugerencias no están disponibles ahora. Inténtalo en un momento.",
  },
  "No threads to show yet": {
    ko: "아직 볼 스레드가 없습니다",
    ja: "表示できるスレッドはまだありません",
    "zh-CN": "还没有可查看的对话",
    es: "Aún no hay hilos que mostrar",
  },
  "This device can only view. Threads started on the computer appear here.": {
    ko: "이 기기는 볼 수만 있습니다. 이 컴퓨터에서 스레드가 시작되면 여기에 나타납니다.",
    ja: "このデバイスは閲覧のみ可能です。コンピューターで開始されたスレッドはここに表示されます。",
    "zh-CN": "此设备只能查看。在电脑上开始的对话会显示在这里。",
    es: "Este dispositivo solo puede ver. Los hilos que se inicien en el ordenador aparecerán aquí.",
  },

  // Settings
  "This device can only view, so settings can't be changed here.": {
    ko: "이 기기는 보기만 할 수 있어 여기서 설정을 바꿀 수 없습니다.",
    ja: "このデバイスは閲覧のみ可能なため、ここで設定を変更できません。",
    "zh-CN": "此设备只能查看，因此无法在这里更改设置。",
    es: "Este dispositivo solo puede ver, así que no puede cambiar los ajustes aquí.",
  },
  "The server doesn't share these settings with a device that can only view.": {
    ko: "서버는 보기만 할 수 있는 기기에는 이 설정을 보내지 않습니다.",
    ja: "サーバーは、閲覧のみ可能なデバイスにはこの設定を送りません。",
    "zh-CN": "服务器不会向只能查看的设备提供这些设置。",
    es: "El servidor no comparte estos ajustes con un dispositivo que solo puede ver.",
  },
};
