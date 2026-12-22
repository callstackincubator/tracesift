---
"@callstack/tracesift": patch
---

Release React Native recordings now count an unnamed handler in your own files as your code, labelled by its file and line. Hermes inlines small named functions into such handlers, which used to put their time under "never entered your code" and produce headline shares above 100%.
