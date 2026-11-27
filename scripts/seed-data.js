// Seeded demo: Grandma Ada, two past sessions. Shared by seed.js and the tests.
const DAY = 86400000;

function seedPerson(now = Date.now()) {
  const s1 = new Date(now - 8 * DAY).toISOString();
  const s2 = new Date(now - 3 * DAY).toISOString();
  const at = (base, min) => new Date(new Date(base).getTime() + min * 60000).toISOString();
  const ans = (id, base, min, question, text) => ({ id: `grandma-ada-${id}`, at: at(base, min), question, text });

  const market = {
    id: 'seedmkt1', mode: 'story', title: 'Selling akara at Itoku market', createdAt: s1,
    answers: [
      ans('a1', s1, 0, 'Hello Ada. Tell me about a day you will never forget.',
        'When I was nine my mother woke me before the cock crowed and said, Ada, today you sell the akara alone. We lived in Abeokuta, near Itoku market.'),
      ans('a2', s1, 3, 'What happened when you got to the market?',
        'I carried the tray on my head and my legs were shaking. A woman in a blue wrapper bought the first ten and told me, you fry well, small girl. By noon the tray was empty.'),
      ans('a3', s1, 6, 'How did the day end?',
        'I ran home with the coins tied in my wrapper. My mother counted them twice and laughed. From that day she called me her market woman, and I still am.'),
    ],
    map: {
      title: 'Selling akara at Itoku market', who: ['Ada', 'her mother', 'a woman in a blue wrapper'], where: 'Itoku market, Abeokuta',
      when: 'when she was nine', what: 'Sold the akara tray alone for the first time and sold out by noon',
      ending: 'Her mother counted the coins twice, laughed, and called her her market woman',
      people: ['Ada', 'her mother'], places: ['Abeokuta', 'Itoku market'], years: [], gaps: [], next_question: '', complete: true,
    },
  };

  const boat = {
    id: 'seedboat', mode: 'story', title: "Uncle Tunde's boat", createdAt: at(s1, 8),
    answers: [
      ans('a4', s1, 9, 'Who else in the family had stories like that?',
        'My Uncle Tunde had a boat on the Lagos lagoon. He painted it green and yellow and called it Iya Mi, after his mother.'),
      ans('a5', s1, 12, 'What did he use the boat for?',
        'Every Saturday in 1962 he took us children out to fish. He let me hold the net and he sang the whole time. That boat was his pride.'),
    ],
    map: {
      title: "Uncle Tunde's boat", who: ['Uncle Tunde', 'Ada', 'the children'], where: 'Lagos lagoon', when: '1962',
      what: 'Uncle Tunde took the children fishing every Saturday in his green and yellow boat, Iya Mi', ending: '',
      people: ['Uncle Tunde', 'Ada'], places: ['Lagos lagoon'], years: ['1962'],
      gaps: [{ field: 'ending', label: 'How it ended', question: 'What happened to the boat in the end?' }], next_question: 'What happened to the boat in the end?', complete: false,
    },
  };

  const jollof = {
    id: 'seedjlf1', mode: 'recipe', title: "Ada's party jollof", createdAt: s2,
    answers: [
      ans('a6', s2, 0, 'Which dish should we write down today, the one everyone asks you for?',
        'My party jollof. You need four cups of long grain rice, six big tomatoes, three tatashe peppers, two onions, and the scotch bonnet. And groundnut oil, about one cup.'),
      ans('a7', s2, 4, 'How do you cook the pepper base?',
        'Blend the tomatoes, tatashe and onion. Fry it in the oil on medium heat for forty minutes, until the oil floats on top and it stops tasting sour.'),
      ans('a8', s2, 8, 'And the rice?',
        'Wash the rice, add it with the stock and cover the pot with foil under the lid. Low heat for thirty minutes and do not stir it. The rice is ready when it is soft. The secret is to let the bottom burn just a little, for that smoky party taste.'),
    ],
    map: {
      title: "Ada's party jollof",
      ingredients: [
        { item: 'long grain rice', quantity: '4 cups' }, { item: 'big tomatoes', quantity: '6' }, { item: 'tatashe peppers', quantity: '3' },
        { item: 'onions', quantity: '2' }, { item: 'scotch bonnet', quantity: '' }, { item: 'groundnut oil', quantity: 'about 1 cup' }, { item: 'stock', quantity: '' },
      ],
      steps: [
        'Blend the tomatoes, tatashe and onion.',
        'Fry the blend in the oil on medium heat for forty minutes, until the oil floats on top and it stops tasting sour.',
        'Wash the rice and add it with the stock.',
        'Cover the pot with foil under the lid. Low heat for thirty minutes. Do not stir.',
      ],
      times: 'Base 40 minutes; rice 30 minutes', heat: 'Medium for the base, low for the rice',
      doneness: 'Base: oil floats on top and it stops tasting sour. Rice: soft.',
      secret: 'Let the bottom burn just a little, for that smoky party taste.',
      people: [], places: [], years: [],
      gaps: [{ field: 'quantities', label: 'Exact quantities', question: 'How many scotch bonnets do you use, and how much stock?' }],
      next_question: 'How many scotch bonnets do you use, and how much stock?', complete: false,
    },
  };

  return {
    id: 'grandma-ada', name: 'Grandma Ada', family: 'adeyemi', createdAt: s1,
    sessions: [{ id: 'sess01', date: s1.slice(0, 10), mode: 'story' }, { id: 'sess02', date: s2.slice(0, 10), mode: 'recipe' }],
    stories: [market, boat, jollof],
  };
}

module.exports = { seedPerson };
