// Русская подсказка, инструкция модели, слова для поиска
const russianGroups = {
  Эмоции: [
    ["Радость", "happy", "счаст весёл улыбка хорошо"],
    ["Грусть", "sad", "печаль уныние тоска слёзы грустно"],
    ["Восторг", "excited", "радость счастье восторженно воодушевление"],
    ["Злость", "angry", "гнев ярость сердито раздражение"],
    ["Удивление", "surprised", "шок изумление"],
    ["Страх", "scared", "испуг ужас тревога боится"],
    ["Нежность", "tenderly", "любовь ласково тепло мягко"],
    ["Сарказм", "sarcastic", "ирония насмешка издёвка"],
    ["Тревога", "nervous", "страх нервно волнение"],
    ["Смущение", "embarrassed", "стыд неловкость"],
    ["Отчаяние", "desperate", "грусть печаль безнадёжность"],
    ["Разочарование", "disappointed", "грусть печаль обида"],
    ["Спокойствие", "calmly", "мирно спокойно ровно"],
    ["Игривость", "playful", "весело флирт шутка"],
  ],
  Звуки: [
    ["Смех", "laughs", "радость хохот смешно смеётся"],
    ["Вздох", "sighs", "грусть выдох усталость"],
    ["Хихиканье", "giggles", "смех смешок радость"],
    ["Усмешка", "chuckles", "смех ирония"],
    ["Всхлип", "sobs", "плач слёзы грусть печаль"],
    ["Резкий вдох", "gasps", "испуг удивление"],
    ["Кашель", "coughs", "кашляет"],
    ["Зевок", "yawns", "сонно усталость"],
    ["Вдох", "inhales deeply", "дыхание"],
    ["Выдох", "exhales", "дыхание"],
    ["Прочистить горло", "clears throat", "кашель"],
  ],
  Подача: [
    ["Шёпот", "whisper", "тихо шепчет секрет"],
    ["Крик", "shouting", "громко орёт злость"],
    ["Со смехом", "laughing", "смех весело радость"],
    ["Сквозь слёзы", "crying", "грусть плач печаль рыдание"],
    ["Мягко", "softly", "тихо нежность"],
    ["Дрожащий голос", "trembling voice", "страх волнение"],
    ["Серьёзно", "serious", "строго"],
    ["Устало", "tired", "сонно вымотан"],
    ["Монотонно", "monotone", "скучно ровно"],
    ["Торжественно", "solemnly", "пафос важно"],
    ["Загадочно", "mysteriously", "тайна секрет"],
  ],
  Ритм: [
    ["Пауза", "pause", "молчание тишина"],
    ["Короткая пауза", "short pause", "молчание тишина"],
    ["Длинная пауза", "long pause", "молчание тишина"],
    ["Медленно", "slowly", "медленнее скорость"],
    ["Быстро", "rapidly", "быстрее скорость"],
    ["Запинка", "hesitates", "заминка пауза неуверенно"],
    ["С акцентом на слове", "emphasis", "выделить ударение emphasis"],
  ],
};
const russianSamples = [
  [
    "Диалог",
    [
      ["[whisper] Тише. Ты тоже это слышишь?"],
      ["[laughs] Да это же кот! Он опять нашёл пакет."],
    ],
  ],
  [
    "Рассказ",
    [
      [
        "[mysteriously] В тот вечер в городе погасли все фонари. [pause] Кроме одного. И он двигался.",
      ],
    ],
  ],
  [
    "Реклама",
    [
      [
        "[excited] Представьте, что ваш любимый кофе уже ждёт вас у двери. [softly] Доброе утро начинается здесь.",
      ],
    ],
  ],
  [
    "Эмоции",
    [
      [
        "[sighs] Я уже думала, ты не придёшь. [laughs] Ну что ты стоишь? Обними меня!",
      ],
    ],
  ],
];
const russianDemo =
  "Каждую субботу я встаю пораньше, завариваю кофе и иду на набережную встречать рассвет. Хочешь со мной?";

const englishGroups = {};
const categories = ["Emotions", "Sounds", "Delivery", "Pace"];
const moodWords = {
  sad: "grief sorrow unhappy sadness melancholy",
  sobs: "cry tears sad grief",
  crying: "sad tears sobbing",
  sighs: "sad tired breath",
  excited: "joy happy excitement",
  happy: "joy cheerful smile",
  furious: "anger",
  angry: "mad anger rage",
  scared: "fear panic afraid",
  nervous: "anxiety fear",
  laughs: "happy laughter funny",
  giggles: "laugh fun",
  whisper: "quiet soft secret",
  shouting: "yell loud scream",
  desperate: "sad despair",
  disappointed: "sad unhappy",
  hesitates: "pause uncertain",
};
Object.values(russianGroups).forEach((items, i) => {
  englishGroups[categories[i]] = items.map(([name, tag, keys]) => [
    tag[0].toUpperCase() + tag.slice(1),
    tag,
    [name, keys, moodWords[tag] || ""].join(" "),
  ]);
});
const englishSamples = [
  [
    "Dialogue",
    [
      ["[whisper] Wait. Did you hear that too?"],
      ["[laughs] It’s the cat! He found another paper bag."],
    ],
  ],
  [
    "Story",
    [
      [
        "[mysteriously] That night every street light went out. [pause] Except one. And it was moving.",
      ],
    ],
  ],
  [
    "Ad",
    [
      [
        "[excited] Imagine your favorite coffee waiting at your door. [softly] A good morning starts here.",
      ],
    ],
  ],
  [
    "Emotions",
    [
      [
        "[sighs] I thought you weren’t coming. [laughs] Come on, give me a hug!",
      ],
    ],
  ],
];
const englishDemo =
  "Every Saturday I get up early, make a cup of coffee and walk down to the river to watch the sunrise. Want to come along?";
function language() {
  const choice = storage.data.settings.language;
  if (choice === "ru" || choice === "en") return choice;
  return /^ru(-|$)/i.test(navigator.language) ? "ru" : "en";
}
let locale = language();
const tr = (ru, en) => (locale === "ru" ? ru : en);
let groups = tr(russianGroups, englishGroups),
  samples = tr(russianSamples, englishSamples),
  demo = tr(russianDemo, englishDemo);
