'use strict';
let gedSource = '';
let originalBytes = null;
let gedFormat = {encoding: 'utf-8', bom: false};
let fileHandle = null;
let dirty = false;
let fileBusy = false;
let projectDirectory = null;
const blankTree = '0 HEAD\n1 GEDC\n2 VERS 7.0\n0 TRLR\n';
const isGed = name => /\.(ged|gedcom)$/i.test(name);

function showFileState() {
  $('save').disabled = !dirty || fileBusy;
  $('save').hidden = $('open').hidden = !projectDirectory;
  $('project-menu').hidden = !projectDirectory;
  $('tree-toolbar').hidden = !projectDirectory;
  $('tree-zoom').hidden = !projectDirectory;
  $('project-empty').hidden = !projectDirectory || !!data?.people.size;
  $('add-person').hidden = !projectDirectory;
  $('add-family').hidden = !data?.people.size;
  $('save').title = dirty ? 'Есть несохранённые изменения (Ctrl+S)' : 'Сохранить проект (Ctrl+S)';
}

function resetEditor(text) {
  gedSource = text;
  originalBytes = null;
  fileHandle = null;
  gedFormat = {encoding: 'utf-8', bom: false};
  dirty = false;
  showFileState();
}

function mayReplace() {
  return !fileBusy && !editDialog.open && (!dirty || confirm('Открыть другое дерево и потерять несохранённые изменения?'));
}

async function readGed(file) {
  if (file.size > 80 * 1024 * 1024) throw Error('Файл больше 80 МБ. Экспортируйте отдельную ветвь.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = GedEdit.decode(bytes);
  const parsed = GedCore.parse(format.text, {allowEmpty:true});
  return {bytes, format, parsed};
}

async function freshFile(directory, suggestedName, bytes, exactName = false) {
  const split = suggestedName.lastIndexOf('.');
  const stem = suggestedName.slice(0, split), extension = suggestedName.slice(split);
  for (let i = 1; ; i++) {
    if (i > 1 && exactName) throw Error('Имя портрета занято. Повторите сохранение карточки.');
    const name = i === 1 ? suggestedName : stem + '-' + i + extension;
    try {
      await directory.getFileHandle(name);
      continue;
    } catch (error) {
      if (error.name === 'TypeMismatchError') continue;
      if (error.name !== 'NotFoundError') throw error;
    }
    const handle = await directory.getFileHandle(name, {create:true});
    const writer = await handle.createWritable({mode:'exclusive'});
    try {
      await writer.write(bytes);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    return handle;
  }
}

async function projectOperation(action) {
  if (fileBusy) return;
  fileBusy = true;
  showFileState();
  try {
    await action();
  } catch (error) {
    if (error.name !== 'AbortError') toast(error.message);
  } finally {
    fileBusy = false;
    showFileState();
  }
}

function chooseProjectFolder() {
  if (!window.showDirectoryPicker) throw Error('Откройте редактор в Chrome или Edge для доступа к папкам.');
  return window.showDirectoryPicker({id:'ged-project', mode:'readwrite'});
}

async function createProject() {
  if (!mayReplace()) return;
  await projectOperation(async () => {
    const parent = await chooseProjectFolder();
    const name = prompt('Введите имя новой папки проекта:', 'Семейное дерево')?.trim();
    if (!name) return;
    if (/^[.]+$|[. ]$|[<>:"/\\|?*\u0000-\u001f]|^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) {
      throw Error('Введите допустимое имя папки.');
    }
    for await (const entry of parent.values()) {
      if (entry.name.toLowerCase() === name.toLowerCase()) throw Error('Папка или файл с таким именем уже есть. Выберите другое имя.');
    }
    const directory = await parent.getDirectoryHandle(name, {create:true});
    await openEmptyProject(directory);
  });
}

function pickProjectGed(files) {
  if (files.length < 2) return Promise.resolve(files[0]);
  const dialog = $('project-file-dialog'), choices = $('project-file-choice');
  choices.replaceChildren(...files.map((handle, index) => new Option(handle.name, index)));
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'open' ? files[Number(choices.value)] : null);
    }, {once:true});
    dialog.returnValue = '';
    dialog.showModal();
  });
}

async function openProject() {
  if (!mayReplace()) return;
  await projectOperation(async () => {
    const directory = await chooseProjectFolder();
    const files = [];
    for await (const entry of directory.values()) if (entry.kind === 'file' && isGed(entry.name)) files.push(entry);
    files.sort((a, b) => a.name.localeCompare(b.name, 'ru', {numeric:true}));
    if (!files.length) {
      await openEmptyProject(directory);
      return;
    }
    const handle = await pickProjectGed(files);
    if (!handle) return;
    const snapshot = await readGed(await handle.getFile());
    await activateProject(directory, snapshot, handle);
  });
}

async function openEmptyProject(directory) {
  const format = {text:blankTree, encoding:'utf-8', bom:false};
  const parsed = GedCore.parse(blankTree, {allowEmpty:true});
  await activateProject(directory, {format, parsed, bytes:null}, null);
  toast('Папка готова. Импортируйте GEDCOM или добавьте первого человека.');
}

async function findProjectMedia(directory, tree) {
  const requested = new Set([...tree.people.values()].flatMap(person => person.media)
    .map(normalizeMediaPath).filter(Boolean));
  if (!requested.size) return [];
  const names = new Set([...requested].map(path => path.split('/').at(-1)));
  const byPath = new Map(), byName = new Map();
  const directories = [{handle:directory, prefix:''}];
  for (const {handle, prefix} of directories) {
    for await (const entry of handle.values()) {
      const path = prefix + entry.name.toLowerCase();
      if (entry.kind === 'directory') {
        directories.push({handle:entry, prefix:path + '/'});
      } else if (names.has(entry.name.toLowerCase()) && /\.(jpe?g|png|gif|webp|bmp)$/i.test(entry.name)) {
        byPath.set(path, entry);
        const name = entry.name.toLowerCase();
        byName.set(name, byName.has(name) ? null : entry);
      }
    }
  }
  const media = [];
  for (const path of requested) {
    const match = byPath.get(path) || byName.get(path.split('/').at(-1));
    if (!match) continue;
    try { media.push([path, await match.getFile()]); } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
  }
  return media;
}

function applyProjectMedia(media) {
  photoUrls.forEach(URL.revokeObjectURL);
  photoUrls = [];
  photos.clear();
  for (const [path, file] of media) {
    const url = URL.createObjectURL(file);
    photos.set(path, url);
    photoUrls.push(url);
  }
}

async function activateProject(directory, snapshot, handle, media) {
  media ??= await findProjectMedia(directory, snapshot.parsed);
  projectDirectory = directory;
  load(snapshot.format.text, snapshot.parsed);
  originalBytes = snapshot.bytes;
  gedFormat = snapshot.format;
  fileHandle = handle;
  applyProjectMedia(media);
  $('project-menu-dialog').close();
  render();
  showFileState();
}

async function importGedFile(file) {
  if (!file || !projectDirectory || !mayReplace()) return;
  await projectOperation(async () => {
    if (!isGed(file.name)) throw Error('Выберите файл .ged или .gedcom.');
    const snapshot = await readGed(file);
    const media = await findProjectMedia(projectDirectory, snapshot.parsed);
    const handle = await freshFile(projectDirectory, file.name, snapshot.bytes);
    await activateProject(projectDirectory, snapshot, handle, media);
    toast('Рабочая копия создана: ' + handle.name);
  });
}

function equalBytes(a, b) {
  return a && b && a.length === b.length && a.every((byte, index) => byte === b[index]);
}
async function ensureUnchanged(handle) {
  const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
  if (!equalBytes(bytes, originalBytes)) {
    throw Error('Файл проекта изменился на диске. Сохранение отменено.');
  }
}

async function saveGedFile() {
  if (!dirty || fileBusy) return;
  fileBusy = true;
  showFileState();
  let stream;
  try {
    const bytes = GedEdit.encode(gedSource, gedFormat);
    if (!fileHandle) {
      fileHandle = await freshFile(projectDirectory, 'tree.ged', bytes);
    } else {
      if (fileHandle.requestPermission && await fileHandle.requestPermission({mode:'readwrite'}) !== 'granted') {
        throw Error('Браузер не разрешил запись в папку проекта.');
      }
      await ensureUnchanged(fileHandle);
      stream = await fileHandle.createWritable({mode:'exclusive'});
      await stream.write(bytes);
      await ensureUnchanged(fileHandle);
      await stream.close();
      stream = null;
    }
    originalBytes = bytes;
    gedFormat = GedEdit.decode(bytes);
    gedSource = gedFormat.text;
    dirty = false;
    toast('Изменения записаны в «' + fileHandle.name + '».');
  } catch (error) {
    if (stream) await stream.abort().catch(() => {});
    if (error.name !== 'AbortError') toast(error.message);
  } finally {
    fileBusy = false;
    showFileState();
  }
}

function applyEdit(text, nextPerson = selected, fitTree = false) {
  if (fileBusy) throw Error('Дождитесь завершения записи файла.');
  const parsed = GedCore.parse(text);
  dirty ||= text !== gedSource;
  gedSource = text;
  data = parsed;
  selected = data.people.has(nextPerson) ? nextPerson : data.people.keys().next().value;
  if (bloodAnchor && !data.people.has(bloodAnchor)) bloodAnchor = null;
  details(selected);
  if (fitTree && !bloodAnchor) focus(selected);
  $('results').hidden = true;
  showFileState();
}

const editDialog = $('edit-dialog');
const editForm = $('edit-form');
let editPending = false;
editDialog.addEventListener('cancel', event => {
  if (editPending) event.preventDefault();
});

async function copyPortrait(file, edit) {
  if (file.size > 20 * 1024 * 1024) throw Error('Выберите фотографию размером до 20 МБ.');
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const gif = String.fromCharCode(...signature.slice(0, 6));
  const extension = signature[0] === 255 && signature[1] === 216 && signature[2] === 255 ? 'jpg' :
    [137,80,78,71,13,10,26,10].every((byte, i) => byte === signature[i]) ? 'png' :
    /^(GIF87a|GIF89a)$/.test(gif) ? 'gif' : '';
  if (!extension) throw Error('Выберите изображение JPG, PNG или GIF.');
  try {
    const bitmap = await createImageBitmap(file);
    bitmap.close();
  } catch {
    throw Error('Не удалось открыть изображение. Проверьте файл.');
  }
  const folder = await projectDirectory.getDirectoryHandle('photos', {create:true});
  const token = [...crypto.getRandomValues(new Uint8Array(8))].map(n => n.toString(16).padStart(2, '0')).join('');
  const name = 'p-' + token + '.' + extension;
  const result = edit('photos/' + name);
  await freshFile(folder, name, file, true);
  const path = 'photos/' + name;
  const url = URL.createObjectURL(file);
  photos.set(path, url);
  photoUrls.push(url);
  return result;
}
const inputField = (name, label, value = '', extra = '') =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
const dateField = (name, label, value) =>
  inputField(name, label, GedEdit.dateForInput(value), 'placeholder="ДД.ММ.ГГГГ"');

function readDate(value, previous, label) {
  try {
    return GedEdit.dateFromInput(value, previous);
  } catch (error) {
    throw Error(label + '. ' + error.message);
  }
}

function showForm(title, content, submit, remove) {
  editDialog.classList.remove('person-editor');
  $('edit-title').textContent = title;
  $('edit-fields').innerHTML = content;
  $('edit-error').textContent = '';
  const removeButton = $('edit-remove');
  removeButton.hidden = !remove;
  async function run(action) {
    if (editPending) return;
    editPending = true;
    const buttons = editForm.querySelectorAll('.dialog-actions button');
    buttons.forEach(button => button.disabled = true);
    try {
      await action();
      editDialog.close();
    } catch (error) {
      $('edit-error').textContent = error.name === 'AbortError' ? 'Выбор папки отменён.' : error.message;
    } finally {
      buttons.forEach(button => button.disabled = false);
      editPending = false;
    }
  }
  removeButton.onclick = () => {
    if (confirm('Удалить запись и её семейные ссылки? Изменение попадёт в файл после сохранения.')) run(remove);
  };
  editForm.onsubmit = event => {
    event.preventDefault();
    run(() => submit(new FormData(editForm)));
  };
  editDialog.showModal();
}

const relationRoles = [
  ['father', 'Отец', 'M'], ['mother', 'Мать', 'F'], ['brother', 'Брат', 'M'],
  ['sister', 'Сестра', 'F'], ['child', 'Ребёнок', ''], ['partner', 'Партнёр', '']
];

function prepareRelationFields(origin) {
  const role = editForm.elements.namedItem('relation');
  const family = editForm.elements.namedItem('relation-family');
  const person = data.people.get(origin);
  role.onchange = () => {
    const selection = role.value;
    const parentRole = selection === 'father' || selection === 'mother';
    const siblingRole = selection === 'brother' || selection === 'sister';
    const candidates = parentRole || siblingRole ? person.parents : person.unions;
    const choices = [];
    if (selection) for (const candidate of candidates) {
      try {
        const existing = GedEdit.familyForm(gedSource, candidate.id);
        if (selection === 'father' && existing.slots[0] || selection === 'mother' && existing.slots[1] ||
            selection === 'partner' && existing.slots.every(Boolean)) continue;
        if (siblingRole && !GedCore.isBloodChild(person, candidate)) continue;
        const others = [...existing.slots, ...existing.children]
          .filter(id => id && id !== origin).map(id => data.people.get(id)?.name).filter(Boolean);
        choices.push([candidate.id, others.length ? others.join(', ') + ' · ' + candidate.id : 'Семья ' + candidate.id]);
      } catch {
        // Families with unsupported records remain unchanged.
      }
    }
    family.replaceChildren(new Option('Выберите семью', '', false, true),
      ...choices.map(([id, label]) => new Option(label, id)),
      new Option(selection === 'child' ? 'Новая семья без второго родителя' : 'Новая семья', 'new'));
    if (!selection) {
      family.disabled = true;
      return;
    }
    family.disabled = false;
    if (!choices.length || selection === 'partner') family.value = 'new';
    else if (choices.length === 1 && selection !== 'child') family.value = choices[0][0];
    const sex = relationRoles.find(([value]) => value === selection)?.[2];
    if (sex) editForm.elements.namedItem('sex').value = sex;
  };
  role.onchange();
}

function editPerson(id = null, origin = null) {
  if (fileBusy) return;
  const before = id ? GedEdit.personForm(gedSource, id) : {};
  const sex = ['M', 'F'].includes(before.sex) ? before.sex : 'U';
  const sexOptions = [['M', 'М', '♂', 'Мужской'], ['F', 'Ж', '♀', 'Женский'], ['U', 'Неизвестно', '', 'Неизвестно']]
    .map(([value, label, icon, accessibleLabel]) => `<label class="sex-option" data-sex="${value}">
      <input type="radio" name="sex" value="${value}" aria-label="${accessibleLabel}" ${sex === value ? 'checked' : ''}>
      <span>${icon ? `<i aria-hidden="true">${icon}</i>` : ''}${label}</span>
    </label>`).join('');
  const status = before.status || 'unknown';
  const statusOptions = [['alive', 'Жив'], ['dead', 'Умер'], ['unknown', 'Неизвестно']]
    .map(([value, label]) => `<option value="${value}" ${status === value ? 'selected' : ''}>${label}</option>`).join('');
  const title = [before.surname, before.given, before.patronymic].filter(Boolean).join(' ');
  const relationFields = origin ? `<label>Кем приходится человеку «${esc(data.people.get(origin).name)}»
    <select name="relation" required><option value="">Выберите связь</option>${relationRoles.map(([value, label]) =>
      `<option value="${value}">${label}</option>`).join('')}</select></label>
    <label>Семья для связи<select name="relation-family" required></select></label>` : '';
  showForm(id ? title || data.people.get(id).name : origin ? 'Добавить родственника' : 'Добавить человека',
    relationFields +
    '<label>Фото портрета<input type="file" name="portrait" accept="image/jpeg,image/png,image/gif"><small>JPG, PNG или GIF. Фото копируется в папку проекта.</small></label>' +
    '<div class="name-fields">' +
    inputField('surname', 'Фамилия', before.surname) +
    inputField('given', 'Имя', before.given) +
    inputField('patronymic', 'Отчество', before.patronymic) +
    inputField('birthSurname', 'Фамилия при рождении', before.birthSurname) +
    '</div>' +
    `<fieldset class="sex-field"><legend>Пол</legend><div class="sex-options">${sexOptions}</div></fieldset>` +
    `<label>Статус<select name="status">${statusOptions}</select></label>` +
    dateField('BIRTDate', 'Дата рождения', before.BIRTDate) +
    inputField('BIRTPlace', 'Место рождения', before.BIRTPlace) +
    '<div id="death-fields" hidden>' +
    dateField('DEATDate', 'Дата смерти', before.DEATDate) +
    inputField('DEATPlace', 'Место смерти', before.DEATPlace) + '</div>',
    async values => {
      const file = values.get('portrait');
      const role = values.get('relation');
      const familyId = values.get('relation-family');
      values.delete('portrait');
      values.delete('relation');
      values.delete('relation-family');
      const changes = Object.fromEntries([...values].map(([key, value]) => [key, value.trim()]));
      changes.BIRTDate = readDate(changes.BIRTDate, before.BIRTDate, 'Дата рождения');
      if (values.has('DEATDate')) changes.DEATDate = readDate(changes.DEATDate, before.DEATDate, 'Дата смерти');
      if (id && changes.sex === sex) delete changes.sex;
      for (const key of Object.keys(changes)) if (changes[key] === before[key]) delete changes[key];
      const savePerson = extra => origin
        ? GedEdit.addRelative(gedSource, origin, role, familyId === 'new' ? null : familyId, extra, GedCore.parse)
        : GedEdit.editPerson(gedSource, id, extra);
      const result = file?.name
        ? await copyPortrait(file, portrait => savePerson({...changes, portrait}))
        : savePerson(changes);
      applyEdit(result.text, result.id, !id);
    },
    id && (() => applyEdit(GedEdit.removeRecord(gedSource, id, 'INDI'))));
  editDialog.classList.add('person-editor');
  const statusField = editForm.elements.namedItem('status');
  function updateDeathFields() {
    const hidden = statusField.value !== 'dead';
    $('death-fields').hidden = hidden;
    for (const name of ['DEATDate', 'DEATPlace']) {
      editForm.elements.namedItem(name).disabled = hidden;
    }
  }
  statusField.onchange = updateDeathFields;
  updateDeathFields();
  if (origin) prepareRelationFields(origin);
}

function editFamily(id = null, member = null, asChild = false) {
  if (fileBusy) return;
  const before = id ? GedEdit.familyForm(gedSource, id) :
    {slots: [asChild ? '' : member || '', ''], children: asChild ? [member] : [], marriage: ''};
  const people = [...data.people.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  function personSelect(name, label, id) {
    const unknown = id && !data.people.has(id) ? `<option selected value="${esc(id)}">Отсутствующая запись ${esc(id)}</option>` : '';
    return `<label>${label}<select name="${name}"><option value="">Не выбран</option>${unknown}${
      people.map(p => `<option value="${esc(p.id)}" ${p.id === id ? 'selected' : ''}>${esc(p.name)} · ${esc(p.id)}</option>`).join('')
    }</select></label>`;
  }
  showForm(id ? 'Редактировать семью' : 'Добавить семью',
    personSelect('partner1', 'Участник семьи 1 (HUSB)', before.slots[0]) +
    personSelect('partner2', 'Участник семьи 2 (WIFE)', before.slots[1]) +
    '<div id="child-fields"></div><button type="button" id="add-child">＋ Добавить ребёнка</button>' +
    dateField('marriage', 'Дата брака', before.marriage),
    values => {
      const result = GedEdit.editFamily(gedSource, id, {
        slots: [values.get('partner1'), values.get('partner2')],
        children: values.getAll('child').filter(Boolean),
        marriage: readDate(values.get('marriage'), before.marriage, 'Дата брака')
      }, GedCore.parse);
      applyEdit(result.text);
    },
    id && (() => applyEdit(GedEdit.removeRecord(gedSource, id, 'FAM'))));
  const addChild = (id = '') => {
    const row = document.createElement('div');
    row.className = 'child-row';
    row.innerHTML = personSelect('child', 'Ребёнок', id) + '<button type="button" aria-label="Убрать ребёнка из семьи">×</button>';
    row.lastElementChild.onclick = () => row.remove();
    $('child-fields').append(row);
  };
  before.children.forEach(addChild);
  $('add-child').onclick = () => addChild();
}

function editControls(p) {
  const familyButton = f => `<button type="button" data-edit-family="${esc(f.id)}">Редактировать семью</button>`;
  return `<div class="edit-actions"><button id="edit-person">Редактировать</button>
    <button id="new-union">＋ Семья</button><button id="new-parents">＋ Родители</button></div>
    ${p.parents.map(f => `<div class="family-edit-link">Родительская семья ${esc(f.id)} ${familyButton(f)}</div>`).join('')}
    ${p.unions.map(f => `<div class="family-edit-link">Семья ${esc(f.id)} ${familyButton(f)}</div>`).join('')}`;
}

function startEdit(action) {
  try { action(); } catch (error) { toast(error.message); }
}
$('details').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.id === 'edit-person') startEdit(() => editPerson(selected));
  if (button.id === 'new-union') startEdit(() => editFamily(null, selected));
  if (button.id === 'new-parents') startEdit(() => editFamily(null, selected, true));
  if (button.dataset.editFamily) startEdit(() => editFamily(button.dataset.editFamily));
});
$('add-person').onclick = () => startEdit(() => editPerson());
$('add-family').onclick = () => startEdit(() => editFamily());
$('edit-cancel').onclick = () => editDialog.close();
$('save').onclick = saveGedFile;
$('open').onclick = () => { if (projectDirectory && !fileBusy && !editDialog.open) $('file').click(); };
$('empty-import').onclick = $('open').onclick;
$('empty-person').onclick = $('add-person').onclick;
$('file').onchange = event => {
  importGedFile(event.target.files[0]);
  event.target.value = '';
};
$('welcome-create').onclick = $('project-create').onclick = createProject;
$('welcome-open').onclick = $('project-open').onclick = openProject;
$('project-menu').onclick = () => { if (!fileBusy) $('project-menu-dialog').showModal(); };
$('photos').onclick = () => projectOperation(async () => {
  if (!projectDirectory) return;
  const media = await findProjectMedia(projectDirectory, data);
  applyProjectMedia(media);
  if (!$('details').hidden && selected) details(selected);
  else render();
  toast('Подключено файлов изображений: ' + media.length);
});
showFileState();
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && data) {
    event.preventDefault();
    if (!editDialog.open) saveGedFile();
  }
});
