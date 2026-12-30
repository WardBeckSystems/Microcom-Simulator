/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/** Asks for one line of text in a window of this page. Gives null on Cancel or Escape. Why: not the browser's own box. */
export function askText(question: string, initial = ''): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog'), form = document.createElement('form'), title = document.createElement('p'), field = document.createElement('input');
    form.method = 'dialog';
    title.textContent = question;
    field.value = initial;
    field.setAttribute('aria-label', question);
    field.style.cssText = 'display:block;width:min(70vw,420px);margin-bottom:8px';
    const key = (text: string, value: string) => { const button = document.createElement('button'); button.value = value; button.textContent = text; return button; };
    form.append(title, field, key('OK', 'ok'), key('Cancel', ''));
    dialog.append(form);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'ok' ? field.value : null); });
    document.body.append(dialog);
    dialog.showModal();
    field.select();
  });
}
