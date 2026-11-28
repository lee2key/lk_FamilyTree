const assert=require('node:assert/strict');
const {parse,layout,subset}=require('./core.js');
const {bloodGroups,selectBloodGroups}=require('./core.js');
const edit=require('./edit-core.js');
const fs=require('node:fs');
const source=`0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Father /Family/
1 NOTE first
2 CONC -part
2 CONT second
1 OBJE @O1@
0 @I2@ INDI
1 NAME Mother /Family/
0 @I3@ INDI
1 NAME Child /Family/
1 FAMC @F1@
0 @I4@ INDI
1 NAME Partner /Other/
0 @I5@ INDI
1 NAME Child /Other/
0 @O1@ OBJE
1 FILE photos/test.jpg
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 @F2@ FAM
1 HUSB @I1@
1 WIFE @I4@
1 CHIL @I5@
0 TRLR`;
const d=parse(source);assert.equal(d.people.size,5);assert.equal(d.people.get('@I1@').notes,'first-part\nsecond');assert.deepEqual(d.people.get('@I1@').media,['photos/test.jpg']);assert.deepEqual([...subset(d,'@I3@','ancestors')].sort(),['@I1@','@I2@','@I3@']);
const l=layout(d);assert.equal(l.positions.size,5);assert.equal(l.cyclic,false);assert(l.positions.get('@I3@').y>l.positions.get('@I1@').y);assert.equal(new Set([...l.positions.values()].map(p=>p.x+','+p.y)).size,5);assert.throws(()=>parse('invalid'));
const cycle=parse(source+'\n0 @F3@ FAM\n1 HUSB @I3@\n1 CHIL @I1@');assert.equal(layout(cycle).cyclic,true);
const mixed = source.replaceAll('\n', '\r\n').replace('1 NAME Father /Family/', '1 NAME Father /Family/\n2 _EXTRA сохранить');
assert.equal(edit.editPerson(mixed, '@I1@', {}).text, mixed);
const renamed = edit.editPerson(mixed, '@I1@', {name:'Иван /Семья/'}).text;
assert.equal(renamed, mixed.replace('Father /Family/', 'Иван /Семья/'));
const added = edit.editPerson(renamed, null, {name:'Анна /Семья/', BIRTDate:'12 MAY 1990'});
const family = edit.editFamily(added.text, '@F1@', {
  slots:['@I1@','@I2@'], children:[added.id], marriage:'1989'
}, parse);
assert.deepEqual(edit.familyForm(family.text, '@F1@').children, [added.id]);
assert.equal(parse(family.text).people.get(added.id).parents[0].id, '@F1@');
assert.equal(parse(family.text).people.get('@I3@').parents.length, 0);
assert.throws(() => edit.editFamily(family.text, null, {
  slots:[added.id,''],children:['@I1@'],marriage:''
}, parse), /цикл/);
const deleted = edit.removeRecord(family.text, added.id, 'INDI');
assert(!deleted.includes(added.id));
assert.throws(() => edit.removeRecord(family.text.replace('0 TRLR', '0 @X1@ NOTE\n1 _LINK '+added.id+'\n0 TRLR'), added.id, 'INDI'), /_LINK/);
const partner = edit.addRelative(source, '@I3@', 'partner', null, {given:'Партнёр'}, parse);
let linked = parse(partner.text);
const union = linked.people.get('@I3@').unions[0].id;
assert(linked.people.get(partner.id).unions[0].partners.includes('@I3@'));
const biological = edit.addRelative(partner.text, '@I3@', 'child', union, {given:'Ребёнок'}, parse);
const adoptive = edit.addRelative(biological.text, '@I3@', 'child', union, {given:'Приёмный'}, parse);
const adoptivePerson = `0 ${adoptive.id} INDI\n1 NAME Приёмный\n2 GIVN Приёмный\n1 FAMC ${union}`;
const adoptionRecord = adoptive.text.replace(adoptivePerson, adoptivePerson + '\n2 PEDI ADOPTED');
assert.notEqual(adoptionRecord, adoptive.text);
linked = parse(adoptionRecord);
assert.deepEqual([...subset(linked,'@I3@','blood')].sort(), ['@I3@','@I1@','@I2@','@I5@',biological.id].sort());
assert.deepEqual([...subset(linked,adoptive.id,'blood')], [adoptive.id]);
const sibling = edit.addRelative(source, '@I4@', 'sister', null, {given:'Сестра'}, parse);
linked = parse(sibling.text);
assert(subset(linked,'@I4@','blood').has(sibling.id));
const row = layout(linked).positions;
assert.equal(row.get('@I4@').y, row.get(sibling.id).y);
const parentFamily = linked.people.get('@I4@').parents[0].id;
const father = edit.addRelative(sibling.text, '@I4@', 'father', parentFamily, {given:'Отец'}, parse);
linked = parse(father.text);
assert.deepEqual(linked.people.get(father.id).unions[0].children, ['@I4@',sibling.id]);
assert.throws(() => edit.addRelative(father.text, '@I4@', 'father', parentFamily, {given:'Ошибка'}, parse), /занята/);

const branchFamilies = [
  [['Grandparent'], ['Parent', 'Uncle']],
  [['Parent', 'OtherParent'], ['Anchor', 'Sibling']],
  [['Anchor', 'Partner'], ['Child']],
  [['Uncle', 'UnclePartner'], ['Cousin']],
  [['Partner', 'OtherPartner'], ['Stepchild']],
  [['Child'], ['Grandchild']],
  [['Sibling'], ['Nephew']]
];
const allNames = new Set(branchFamilies.flat(2));
const branches = parse(['0 HEAD',
  ...[...allNames].flatMap(name => [`0 @${name}@ INDI`, `1 NAME ${name}`]),
  ...branchFamilies.flatMap(([partners, children], index) => [
    `0 @TEST${index}@ FAM`, ...partners.map((name, slot) => `1 ${slot ? 'WIFE' : 'HUSB'} @${name}@`),
    ...children.map(name => `1 CHIL @${name}@`)
  ]), '0 TRLR'].join('\n'));
const branchAnchor = '@Anchor@';
const groups = bloodGroups(branches, branchAnchor);
const expectedGroups = {
  ancestors:['Grandparent', 'Parent', 'OtherParent'],
  descendants:['Child', 'Grandchild'],
  peers:['Sibling'],
  partial:['Uncle', 'Cousin', 'Nephew']
};
for (const [kind, names] of Object.entries(expectedGroups)) {
  assert.deepEqual([...groups[kind]].sort(), names.map(name => `@${name}@`).sort());
}
const filters = ['ancestors','descendants','peers','spouses','partial'];
let referencePositions;
for (let mask = 31; mask >= 0; mask--) {
  const flags = Object.fromEntries(filters.map((key, index) => [key, Boolean(mask & (1 << index))]));
  const expected = new Set([branchAnchor]);
  for (const [key, names] of Object.entries(expectedGroups)) {
    if (flags[key]) for (const name of names) expected.add(`@${name}@`);
  }
  if (flags.spouses) {
    expected.add('@Partner@');
    if (flags.partial) expected.add('@UnclePartner@');
  }
  const selected = selectBloodGroups(branches, branchAnchor, groups, flags);
  assert.deepEqual([...selected].sort(), [...expected].sort(), 'filter combination: ' + mask);
  const {positions} = layout(branches, selected, branchAnchor, referencePositions);
  referencePositions ||= positions;
  if (selected.has('@Cousin@')) assert.equal(positions.get('@Cousin@').y, positions.get(branchAnchor).y);
  if (selected.has('@Uncle@')) assert(positions.get('@Uncle@').y < positions.get(branchAnchor).y);
}
for (const format of [{encoding:'utf-8',bom:true},{encoding:'utf-16le'},{encoding:'utf-16be'}]) {
  assert.equal(edit.decode(edit.encode(family.text, format)).text, family.text);
}
const legacy = family.text.replace('CHAR UTF-8','CHAR ANSI');
assert.equal(edit.decode(edit.encode(legacy,{encoding:'windows-1251'})).text, legacy);
const unicode = legacy.replace('Иван', 'Արամ');
assert.equal(edit.decode(edit.encode(unicode,{encoding:'windows-1251'})).text, unicode.replace('CHAR ANSI','CHAR UTF-8'));
const oldName = mixed.replace('Father /Family/', 'Иванов Пётр Сергеевич');
const oldForm = edit.personForm(oldName, '@I1@');
assert.equal(oldForm.status, 'unknown');
assert.deepEqual([oldForm.surname, oldForm.given, oldForm.patronymic], ['Иванов','Пётр','Сергеевич']);
const person = edit.editPerson(oldName, '@I1@', {
  surname:'Орлова', given:'Анна', patronymic:'Ивановна', birthSurname:'Смирнова', sex:'F', status:'alive'
}).text;
assert.match(person, /1 NAME Анна Ивановна \/Орлова\/\n2 _EXTRA сохранить/);
assert.match(person, /1 NAME \/Смирнова\/\r\n2 TYPE birth/);
assert.equal(edit.personForm(person, '@I1@').birthSurname, 'Смирнова');
for (const version of ['5.5.1', '7.0']) {
  const versioned = source.replace('0 HEAD', '0 HEAD\n1 GEDC\n2 VERS ' + version);
  const updated = edit.editPerson(versioned, '@I2@', {birthSurname:'Смирнова'}).text;
  const expectedType = version === '7.0' ? 'BIRTH' : 'birth';
  assert(updated.includes('1 NAME /Смирнова/\n2 TYPE ' + expectedType + '\n2 SURN Смирнова'));
  const reopened = edit.decode(edit.encode(updated, {encoding:'utf-8', bom:true})).text;
  assert.equal(edit.personForm(reopened, '@I2@').birthSurname, 'Смирнова');
  assert.equal(edit.birthSurnameOf(parse(reopened).people.get('@I2@').raw), 'Смирнова');
}
assert.equal(edit.personForm(person, '@I1@').status, 'alive');
assert.equal(parse(person).people.get('@I1@').status, 'alive');
const portrait = 'photos/p-0001020304050607.jpg';
for (const version of ['5.5.1', '7.0']) {
  const original = source.replace('0 HEAD', '0 HEAD\n1 GEDC\n2 VERS ' + version);
  const updated = edit.editPerson(original, '@I1@', {portrait}).text;
  assert.deepEqual(parse(updated).people.get('@I1@').media, [portrait,'photos/test.jpg']);
  assert.match(updated, version.startsWith('7') ? /2 FORM image\/jpeg/ : /2 FORM jpg/);
}
assert.throws(() => edit.editPerson(source, '@I1@', {portrait:'../../img.jpg'}), /Недопустимый путь/);
const deceased = edit.editPerson(person, '@I1@', {status:'dead', DEATDate:'12 JAN 2020'}).text;
assert.equal(edit.personForm(deceased, '@I1@').status, 'dead');
assert.equal(parse(deceased).people.get('@I1@').death,'12 JAN 2020');
const unknown = edit.editPerson(deceased, '@I1@', {status:'unknown', birthSurname:''}).text;
assert.equal(edit.personForm(unknown, '@I1@').status, 'unknown');
assert.equal(edit.personForm(unknown, '@I1@').birthSurname, '');
assert(!parse(unknown).people.get('@I1@').deceased);
const sourcedDeath = deceased.replace('2 DATE 12 JAN 2020', '2 DATE 12 JAN 2020\r\n2 SOUR @S1@');
assert.throws(() => edit.editPerson(sourcedDeath, '@I1@', {status:'alive'}), /дополнительные данные/);
assert.equal(edit.dateForInput('7 FEB 1980'), '07.02.1980');
assert.equal(edit.dateFromInput('29.02.2000'), '29 FEB 2000');
assert.equal(edit.dateFromInput('07.02.1980', '07 FEB 1980'), '07 FEB 1980');
assert.equal(edit.dateFromInput('ABT 1980', 'ABT 1980'), 'ABT 1980');
assert.equal(edit.dateFromInput('1980'), '1980');
assert.throws(() => edit.dateFromInput('29.02.1900'), /календаре/);
assert.throws(() => edit.dateFromInput('31.04.1980'), /календаре/);
assert.throws(() => edit.dateFromInput('1980.05.20'), /ДД.ММ.ГГГГ/);
// A shorter recorded branch still joins the same generation as the longer branch.
const generations = {
  people: new Map(['a0','a1','a2','a3','b1','b2','b3','child','cousin']
    .map(id => [id, {parents:[],unions:[]} ])),
  families: [
    {partners:['a0'], children:['a1']},
    {partners:['b1'], children:['b2']},
    {partners:['a1'], children:['a2']},
    {partners:['a2'], children:['a3','cousin']},
    {partners:['b2'], children:['b3']},
    {partners:['a3','b3'], children:['child']}
  ]
};
for (const anchor of ['child','a0','b3']) {
  const {positions, cyclic} = layout(generations, undefined, anchor);
  assert.equal(cyclic, false);
  const row = id => positions.get(id).y;
  for (const level of [1,2,3]) assert.equal(row('a'+level), row('b'+level));
  assert.equal(row('a3'), row('cousin'));
  for (const family of generations.families) {
    for (const parent of family.partners) for (const child of family.children) {
      assert.equal(row(child) - row(parent), 390);
    }
  }
}
const path=process.argv[2];if(path){const real=parse(fs.readFileSync(path,'utf8')),result=layout(real);assert.equal(result.positions.size,real.people.size);assert([...result.positions.values()].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)));assert.equal(new Set([...result.positions.values()].map(p=>p.x+','+p.y)).size,real.people.size);console.log(JSON.stringify({people:real.people.size,families:real.families.length,warnings:real.warnings,cyclic:result.cyclic}));}
console.log('PASS: parsing, continuation, media, multiple partners, parent references, filtering, layout, cycles, invalid input');
