.PHONY: test build clean

test:
	node --check src/bootstrap.js
	node --check src/lib/anchors.js
	node --check src/lib/math.js
	node --check src/lib/prompts.js
	node --check src/lib/parse.js
	node --check src/lib/render.js
	node --check src/lib/tasks.js
	node --check src/lib/pdf-preview.js
	node --check tests/trial.js
	node tests/verify.cjs
	node tests/response-test.cjs
	node tests/anchors-test.cjs
	node tests/math-test.cjs
	node tests/prompts-parse-test.cjs
	node tests/render-test.cjs
	node tests/tasks-test.cjs
	node tests/pdf-preview-test.cjs
	node tests/workflow-test.cjs
	python3 -m unittest tests/update-manifest-test.py
	bash tests/release-source-test.sh

build: test
	python3 scripts/build.py

clean:
	rm -f dist/PaperGuide-*-dev.xpi
