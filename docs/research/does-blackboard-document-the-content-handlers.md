# Blackboard content handlers

Evidence from [the 11 August 2026 review](https://github.com/Jerome-Group/ntulearn/blob/174af0ad5c5c6242b498343bfceefae27a6f157e/docs/research/does-blackboard-document-the-content-handlers.md).
The review covered public documentation. It used no student session.

| Source | What it established | Limit for NTULearn |
| --- | --- | --- |
| [Handler table](https://blackboard.github.io/rest-apis/learn/advanced/contenthandler-datatypes) | The public API listed nine supported handlers. [Release 3900.78](https://web.archive.org/web/2024/https://help.blackboard.com/node/46916) also described `resource/x-bb-blankpage`. | The table missed Learning Modules (`resource/x-bb-lesson`) and the SCORM plugin (`resource/x-plugin-scormengine`) in local evidence. Plugins can add keys. |
| [REST examples](https://blackboard.github.io/rest-apis/learn/working-with-apis/creating-content) | `/learn/api/public/v1/` examples used a handler object and a string body. Access required [institutional integration](https://blackboard.github.io/rest-apis/learn/admin/rest-and-learn). | The examples give no contract for `/learn/api/v1/`, `contentDetail`, `body.rawText`, `body.displayText` or `file.permanentUrl`. Student access alone cannot enable the public integration. |
| [Ultra attachments](https://blackboard.github.io/rest-apis/learn/examples/curl-attachments-demo) | Ultra’s example extracted a link from BBML with `data-bbfile`. Original courses used the attachments endpoint. | Neither route establishes a complete inventory of frames, objects or embeds. |
| [Content Collection](https://help.anthology.com/blackboard/administrator/en/tools-management/content-collection.html) | Signed `bbcswebdav` addresses can expire. | Stale resource IDs and `/sessions/` addresses in old embeds were separate local observations. The vendor material did not explain those failures. |
