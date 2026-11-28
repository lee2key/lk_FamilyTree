(function (root) {
  'use strict';
  const linePattern = /^(\d+)\s+(?:(@[^@]+@)\s+)?([\w_]+)(?:\s(.*))?$/;

  // Keep every original line and line ending, including unknown GEDCOM extensions.
  function documentFrom(text) {
    const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
    const records = [], stack = [];
    for (const line of lines) {
      const ending = line.match(/(?:\r\n|\n|\r)$/)?.[0] || '';
      const content = line.slice(0, line.length - ending.length);
      const match = content.match(linePattern);
      if (!match) {
        (stack.at(-1)?.children || records).push({content, ending, children: []});
        continue;
      }
      const [, level, id, tag, value = ''] = match;
      const node = {content, ending, level: +level, id, tag, value, children: []};
      while (stack.length && stack.at(-1).level >= node.level) stack.pop();
      (stack.at(-1)?.children || records).push(node);
      stack.push(node);
    }
    return {records, newline: text.match(/\r\n|\n|\r/)?.[0] || '\r\n'};
  }

  function serialize(doc) {
    const lines = [];
    function visit(nodes) {
      for (const node of nodes) {
        lines.push(node);
        visit(node.children);
      }
    }
    visit(doc.records);
    return lines.map((node, i) => node.content + (node.ending || (i < lines.length - 1 ? doc.newline : ''))).join('');
  }

  const first = (node, tag) => node.children.find(child => child.tag === tag);
  const fields = (node, tag) => node.children.filter(child => child.tag === tag);
  function value(node) {
    if (!node) return '';
    return node.value + node.children.filter(c => c.tag === 'CONC' || c.tag === 'CONT')
      .map(c => (c.tag === 'CONT' ? '\n' : '') + value(c)).join('');
  }
  const get = (node, tag) => value(first(node, tag));
  const isManagedPortrait = path => /^photos\/p-[a-f0-9]{16}\.(jpg|png|gif)$/.test(path);
  function make(doc, level, tag, value = '', id) {
    return {level, tag, value, id, children: [], ending: doc.newline,
      content: `${level} ${id ? id + ' ' : ''}${tag}${value ? ' ' + value : ''}`};
  }
  function record(doc, id, tag) {
    const found = doc.records.filter(n => n.id === id);
    if (found.length !== 1 || found[0].tag !== tag) throw Error('Неоднозначная или отсутствующая запись ' + id);
    return found[0];
  }
  function addRecord(doc, prefix, tag) {
    const reserved = new Set(serialize(doc).match(/@[^@\r\n]+@/g));
    let index = 1;
    while (reserved.has(`@${prefix}${index}@`)) index++;
    const node = make(doc, 0, tag, '', `@${prefix}${index}@`);
    const trailer = doc.records.findIndex(n => n.tag === 'TRLR');
    doc.records.splice(trailer < 0 ? doc.records.length : trailer, 0, node);
    return node;
  }
  function set(doc, parent, tag, next) {
    const old = first(parent, tag);
    if ((!old && !next) || (old && value(old) === next)) return;
    if (/[\r\n\u0000]/.test(next)) throw Error('Используйте одну строку для каждого поля.');
    if (new TextEncoder().encode(next).length > 230) throw Error('Значение поля слишком длинное для строки GEDCOM.');
    const node = make(doc, parent.level + 1, tag, next);
    if (old) {
      node.ending = old.ending;
      node.children = old.children.filter(c => c.tag !== 'CONC' && c.tag !== 'CONT');
      if (!next && node.children.some(c => c.tag)) {
        throw Error('У поля ' + tag + ' есть вложенные данные. Введите новое значение, чтобы сохранить их.');
      }
      parent.children.splice(parent.children.indexOf(old), 1, ...(next ? [node] : node.children));
    } else if (next) {
      parent.children.push(node);
    }
  }

  const nameKeys = ['surname', 'given', 'patronymic'];
  const patronymicEnding = /(?:ович|евич|ич|овна|евна|ична|инична)$/i;
  const birthName = person => fields(person, 'NAME').slice(1)
    .find(name => get(name, 'TYPE').toLowerCase() === 'birth');
  const surnameOf = name => name ? get(name, 'SURN') || value(name).match(/\/([^/]*)\//)?.[1].trim() || '' : '';
  const birthSurnameOf = person => surnameOf(birthName(person));
  function nameParts(person) {
    const name = first(person, 'NAME');
    if (!name) return {surname: '', given: '', patronymic: ''};
    let surname = surnameOf(name);
    const full = value(name).trim();
    const slashed = full.match(/^([^/]*)\/[^/]*\/([^/]*)$/);
    let given = get(name, 'GIVN') || (slashed ? slashed[1].trim() : full);
    if (!slashed && !get(name, 'GIVN')) {
      if (surname) {
        if (given.startsWith(surname + ' ')) given = given.slice(surname.length).trim();
        else if (given.endsWith(' ' + surname)) given = given.slice(0, -surname.length).trim();
        else if (given === surname) given = '';
      } else if (/^[\p{Script=Cyrillic}-]+\s+\p{Script=Cyrillic}/u.test(given)) {
        const [firstWord, ...rest] = given.split(/\s+/);
        if (rest.length > 1 || !patronymicEnding.test(rest[0])) {
          surname = firstWord;
          given = rest.join(' ');
        }
      }
    }
    let patronymic = get(name, '_PATR');
    const ending = given.match(/^(.+?)\s+(\S+)$/);
    if (!patronymic && ending && patronymicEnding.test(ending[2])) [, given, patronymic] = ending;
    else if (patronymic && given.endsWith(' ' + patronymic)) given = given.slice(0, -patronymic.length).trim();
    return {surname, given, patronymic};
  }
  function personForm(text, id) {
    const n = record(documentFrom(text), id, 'INDI');
    const death = first(n, 'DEAT');
    const status = death && value(death) !== 'N' ? 'dead' :
      value(death) === 'N' || get(n, '_LIVING') === 'Y' ? 'alive' : 'unknown';
    const values = {...nameParts(n), birthSurname: birthSurnameOf(n), sex: get(n, 'SEX'), status};
    for (const tag of ['BIRT', 'DEAT']) {
      const event = first(n, tag);
      values[tag + 'Date'] = event ? get(event, 'DATE') : '';
      values[tag + 'Place'] = event ? get(event, 'PLAC') : '';
    }
    return values;
  }
  function saveNameParts(doc, person, changes) {
    const {surname, given, patronymic} = {...nameParts(person), ...changes};
    if (!(surname || given || patronymic)) throw Error('Заполните хотя бы одно поле ФИО.');
    const previous = first(person, 'NAME');
    const suffix = value(previous).match(/^[^/]*\/[^/]*\/(.*)$/)?.[1].trim() || '';
    const full = [given, patronymic, surname && `/${surname}/`, suffix].filter(Boolean).join(' ');
    set(doc, person, 'NAME', full);
    const name = first(person, 'NAME');
    set(doc, name, 'GIVN', given);
    set(doc, name, 'SURN', surname);
    set(doc, name, '_PATR', patronymic);
  }
  function saveBirthSurname(doc, person, surname) {
    let name = birthName(person);
    if (!surname && !name) return;
    if (!first(person, 'NAME')) throw Error('Заполните хотя бы одно поле ФИО.');
    if (!name) {
      name = make(doc, 1, 'NAME');
      person.children.push(name);
      const head = doc.records.find(n => n.tag === 'HEAD');
      const gedc = head && first(head, 'GEDC');
      name.children.push(make(doc, 2, 'TYPE', gedc && get(gedc, 'VERS').startsWith('7') ? 'BIRTH' : 'birth'));
    }
    const parts = value(name).match(/^([^/]*)\/[^/]*\/(.*)$/);
    const next = [parts?.[1].trim(), surname && `/${surname}/`, parts?.[2].trim()].filter(Boolean).join(' ');
    if (!next) {
      if (name.children.some(c => c.tag && !['TYPE', 'SURN'].includes(c.tag) || c.children.length)) {
        throw Error('У имени при рождении есть дополнительные данные. Введите новую фамилию, чтобы сохранить их.');
      }
      person.children.splice(person.children.indexOf(name), 1);
      return;
    }
    const temporary = {level: person.level, children: [name]};
    set(doc, temporary, 'NAME', next);
    const updated = temporary.children[0];
    set(doc, updated, 'SURN', surname);
    person.children[person.children.indexOf(name)] = updated;
  }
  function editPerson(text, id, changes) {
    const doc = documentFrom(text);
    const n = id ? record(doc, id, 'INDI') : addRecord(doc, 'I', 'INDI');
    if (id !== null && !id) throw Error('Нужен идентификатор человека.');
    if ('name' in changes) {
      const name = changes.name.trim();
      if (!name.replace(/\//g, '').trim() || !/^[^/]*(?:\/[^/]*\/[^/]*)?$/.test(name)) {
        throw Error('Введите имя, при необходимости выделив фамилию двумя косыми чертами.');
      }
      if (get(n, 'NAME') !== name) {
        set(doc, n, 'NAME', name);
        const nameNode = first(n, 'NAME');
        const [given, surname, suffix] = name.split('/');
        for (const [tag, part] of [['GIVN', given], ['SURN', surname], ['NSFX', suffix]]) {
          if (first(nameNode, tag)) set(doc, nameNode, tag, (part || '').trim());
        }
      }
    }
    for (const key of [...nameKeys, 'birthSurname']) {
      if (/[\/\r\n\u0000]/.test(changes[key] || '')) throw Error('В полях ФИО нельзя использовать косые черты или переносы строк.');
    }
    if (nameKeys.some(key => key in changes)) saveNameParts(doc, n, changes);
    if ('birthSurname' in changes) saveBirthSurname(doc, n, changes.birthSurname);
    if ('sex' in changes) set(doc, n, 'SEX', changes.sex);
    if ('status' in changes) {
      set(doc, n, '_LIVING', changes.status === 'alive' ? 'Y' : '');
      changes = {...changes, deceased: changes.status === 'dead'};
    }
    for (const tag of ['BIRT', 'DEAT']) {
      const date = changes[tag + 'Date'];
      const place = changes[tag + 'Place'];
      let event = first(n, tag);
      if (tag === 'DEAT' && changes.deceased && value(event) === 'N') {
        event.value = 'Y';
        event.content = '1 DEAT Y';
      }
      if (tag === 'DEAT' && changes.deceased === false) {
        if (fields(n, tag).length > 1 || event?.children.some(c => c.tag && !['DATE','PLAC'].includes(c.tag) || c.children.length)) {
          throw Error('У записи смерти есть дополнительные данные. Их нужно сохранить в исходной записи.');
        }
        if (event) n.children.splice(n.children.indexOf(event), 1);
        continue;
      }
      if (!event && (date || place || (tag === 'DEAT' && changes.deceased))) {
        event = make(doc, 1, tag, date || place ? '' : 'Y');
        n.children.push(event);
      }
      if (!event) continue;
      if (date !== undefined) set(doc, event, 'DATE', date);
      if (place !== undefined) set(doc, event, 'PLAC', place);
    }
    if (changes.portrait) {
      if (!isManagedPortrait(changes.portrait)) throw Error('Недопустимый путь к портрету.');
      const media = addRecord(doc, 'O', 'OBJE');
      const file = make(doc, 1, 'FILE', changes.portrait);
      const extension = changes.portrait.split('.').at(-1);
      const head = doc.records.find(node => node.tag === 'HEAD');
      const version = head && first(head, 'GEDC');
      const format = version && get(version, 'VERS').startsWith('7')
        ? 'image/' + (extension === 'jpg' ? 'jpeg' : extension)
        : extension;
      file.children.push(make(doc, 2, 'FORM', format));
      media.children.push(file);
      const prior = n.children.findIndex(child => child.tag === 'OBJE');
      n.children.splice(prior < 0 ? n.children.length : prior, 0, make(doc, 1, 'OBJE', media.id));
    }
    return {text: serialize(doc), id: n.id};
  }

  function familyForm(text, id) {
    const doc = documentFrom(text);
    const n = record(doc, id, 'FAM');
    const partners = ['HUSB','WIFE'].flatMap(tag => fields(n, tag).map(value));
    if (partners.length > 2 || ['HUSB','WIFE'].some(tag => fields(n, tag).length > 1)) {
      throw Error('В этой семье нестандартные записи партнёров. Редактирование такой семьи недоступно.');
    }
    const slots = ['HUSB','WIFE'].map(tag => get(n, tag));
    const children = fields(n, 'CHIL').map(value);
    for (const person of doc.records.filter(n => n.tag === 'INDI')) {
      if (fields(person, 'FAMS').some(ref => value(ref) === id) && !slots.includes(person.id)) {
        const slot = slots.indexOf('');
        if (slot < 0) throw Error('В этой семье больше двух партнёров.');
        slots[slot] = person.id;
      }
      if (fields(person, 'FAMC').some(ref => value(ref) === id) && !children.includes(person.id)) children.push(person.id);
    }
    return {slots, children: [...new Set(children)], marriage: first(n, 'MARR') ? get(first(n, 'MARR'), 'DATE') : ''};
  }

  function addRelative(text, origin, role, familyId, changes, parse) {
    const person = parse(text).people.get(origin);
    if (!person) throw Error('Исходная карточка не найдена.');
    const roles = ['father', 'mother', 'brother', 'sister', 'child', 'partner'];
    if (!roles.includes(role)) throw Error('Выберите родственную связь.');
    const relatedAsChild = ['father', 'mother', 'brother', 'sister'].includes(role);
    const allowed = relatedAsChild ? person.parents : person.unions;
    if (familyId && !allowed.some(family => family.id === familyId)) throw Error('Выберите семью этого человека.');

    const family = familyId ? familyForm(text, familyId) : {slots:['',''], children:[], marriage:''};
    if (!familyId) {
      if (relatedAsChild) family.children.push(origin);
      else family.slots[person.sex === 'F' || (person.sex !== 'M' && role === 'partner' && changes.sex === 'M') ? 1 : 0] = origin;
    }

    const parentSlot = role === 'father' ? 0 : role === 'mother' ? 1 : -1;
    const partnerSlot = role === 'partner' ? family.slots.indexOf('') : -1;
    if (parentSlot !== -1 && family.slots[parentSlot]) throw Error('У выбранной семьи эта родительская позиция уже занята.');
    if (role === 'partner' && partnerSlot === -1) throw Error('У этой семьи уже есть два партнёра.');
    const added = editPerson(text, null, changes);
    if (parentSlot !== -1) family.slots[parentSlot] = added.id;
    else if (partnerSlot !== -1) family.slots[partnerSlot] = added.id;
    else family.children.push(added.id);
    return {text:editFamily(added.text, familyId || null, family, parse).text, id:added.id};
  }
  function editFamily(text, id, {slots, children, marriage}, parse) {
    const doc = documentFrom(text);
    const n = id ? record(doc, id, 'FAM') : addRecord(doc, 'F', 'FAM');
    const partners = slots.filter(Boolean);
    const members = [...partners, ...children];
    if (!members.length) throw Error('Добавьте хотя бы одного участника семьи.');
    if (new Set(members).size !== members.length) throw Error('Человек может занимать только одну позицию в семье.');
    const prior = id ? familyForm(text, id) : {slots: [], children: []};
    const oldMembers = new Set([...prior.slots.filter(Boolean), ...prior.children]);
    const graph = parse(text).people;
    for (const member of new Set([...members, ...oldMembers])) {
      if (!graph.has(member) && oldMembers.has(member)) continue;
      const person = record(doc, member, 'INDI');
      for (const [tag, list] of [['FAMS', partners], ['FAMC', children]]) {
        const existing = fields(person, tag).filter(ref => value(ref) === n.id);
        if (list.includes(member)) {
          if (!existing.length) person.children.push(make(doc, 1, tag, n.id));
        } else {
          person.children = person.children.filter(ref => !existing.includes(ref));
        }
      }
    }
    for (const [index, tag] of ['HUSB','WIFE'].entries()) {
      const next = slots[index];
      if (get(n, tag) === next) continue;
      n.children = n.children.filter(ref => ref.tag !== tag);
      if (next) n.children.push(make(doc, 1, tag, next));
    }
    n.children = n.children.filter(ref => ref.tag !== 'CHIL' || children.includes(value(ref)));
    for (const child of children) {
      if (!fields(n, 'CHIL').some(ref => value(ref) === child)) n.children.push(make(doc, 1, 'CHIL', child));
    }
    if (marriage || first(n, 'MARR')) {
      if (!first(n, 'MARR')) n.children.push(make(doc, 1, 'MARR'));
      set(doc, first(n, 'MARR'), 'DATE', marriage);
    }
    const result = serialize(doc);
    const updated = parse(result).people;
    for (const parent of partners) for (const child of children) {
      if (graph.get(parent)?.unions.some(f => f.children.includes(child))) continue;
      const seen = new Set();
      const queue = [child];
      for (const descendant of queue) {
        if (descendant === parent) throw Error('Связь создаёт цикл: человек окажется собственным предком.');
        if (seen.has(descendant)) continue;
        seen.add(descendant);
        for (const family of updated.get(descendant)?.unions || []) queue.push(...family.children);
      }
    }
    return {text: result, id: n.id};
  }

  function removeRecord(text, id, tag) {
    const doc = documentFrom(text);
    const target = record(doc, id, tag);
    if (tag === 'INDI' && doc.records.filter(n => n.tag === 'INDI').length <= 1) {
      throw Error('В дереве должен остаться хотя бы один человек.');
    }
    function clearReferences(node) {
      node.children = node.children.filter(child => {
        if (value(child) !== id) return true;
        if (node.level === 0 && ((tag === 'FAM' && node.tag === 'INDI' && ['FAMS','FAMC'].includes(child.tag)) ||
          (tag === 'INDI' && node.tag === 'FAM' && ['HUSB','WIFE','CHIL'].includes(child.tag)))) return false;
        throw Error('На запись ссылается поле ' + child.tag + '. Сначала устраните эту ссылку.');
      });
      node.children.forEach(clearReferences);
    }
    doc.records = doc.records.filter(n => n !== target);
    doc.records.forEach(clearReferences);
    return serialize(doc);
  }

  function decode(bytes) {
    let encoding = 'utf-8', bom = false;
    if (bytes[0] === 255 && bytes[1] === 254) { encoding = 'utf-16le'; bom = true; }
    else if (bytes[0] === 254 && bytes[1] === 255) { encoding = 'utf-16be'; bom = true; }
    else bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
    let text;
    try { text = new TextDecoder(encoding, {fatal: true}).decode(bytes); }
    catch (error) {
      if (bom) throw error;
      encoding = 'windows-1251';
      text = new TextDecoder(encoding).decode(bytes);
    }
    if (/^1 CHAR ANSEL\s*$/im.test(text)) throw Error('Кодировка ANSEL не поддерживается. Экспортируйте GEDCOM в UTF-8.');
    return {text, encoding, bom};
  }
  function encode(text, format) {
    if (format.encoding.startsWith('utf-16')) {
      const bytes = new Uint8Array(2 + text.length * 2);
      const view = new DataView(bytes.buffer);
      const little = format.encoding === 'utf-16le';
      view.setUint16(0, 0xfeff, little);
      for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i), little);
      return bytes;
    }
    if (format.encoding === 'windows-1251') {
      const characters = new TextDecoder('windows-1251').decode(Uint8Array.from({length: 256}, (_, i) => i));
      const codes = new Map([...characters].map((char, index) => [char, index]));
      const chars = [...text];
      if (chars.every(char => codes.has(char))) return Uint8Array.from(chars, char => codes.get(char));
      const doc = documentFrom(text);
      const head = doc.records.find(n => n.tag === 'HEAD');
      if (head) set(doc, head, 'CHAR', 'UTF-8');
      text = serialize(doc);
    }
    return new TextEncoder().encode((format.bom ? '\uFEFF' : '') + text);
  }
  const dateMonths = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
  function dateForInput(value = '') {
    const match = /^(\d{1,2}) ([A-Z]{3}) (\d{4})$/.exec(value);
    if (!match) return value;
    const month = dateMonths.indexOf(match[2]) + 1;
    if (!month) return value;
    return `${match[1].padStart(2, '0')}.${String(month).padStart(2, '0')}.${match[3]}`;
  }

  function dateFromInput(value, previous = '') {
    const text = value.trim();
    if (text === dateForInput(previous).trim()) return previous;
    if (!text || /^(?!0000)\d{4}$/.test(text)) return text;
    const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
    if (!match) throw Error('Введите дату в виде ДД.ММ.ГГГГ или укажите только год.');
    const [, day, month, year] = match;
    const leap = +year % 4 === 0 && (+year % 100 !== 0 || +year % 400 === 0);
    const limits = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!+year || !+day || !limits[+month - 1] || +day > limits[+month - 1]) {
      throw Error('Такой даты нет в календаре.');
    }
    return `${+day} ${dateMonths[+month - 1]} ${year}`;
  }

  const api = {personForm, editPerson, addRelative, familyForm, removeRecord, editFamily, decode, encode, dateForInput, dateFromInput, nameParts, birthSurnameOf, isManagedPortrait};
  root.GedEdit = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
