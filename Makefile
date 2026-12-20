.PHONY: test build
test:
	node --check src/bootstrap.js
	node --check tests/trial.js
	node tests/verify.cjs
	node tests/response-test.cjs

build: test
	python3 scripts/build.py
