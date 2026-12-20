PY ?= python
DATA ?= demo-data

install:
	$(PY) -m pip install -r requirements.txt

test:            ## unit + end-to-end tests (about 1 minute)
	$(PY) -m pytest -q -W ignore tests

demo:            ## simulate 3 days of traffic, then run the whole ETL pipeline
	rm -rf $(DATA)
	$(PY) -m simulator.simulate --data_dir $(DATA)
	$(PY) -m etl.run_pipeline --lake_root $(DATA)/lake --config_path config/jurisdictions.json

api:             ## run the HTTP API with Swagger docs at http://127.0.0.1:8000/docs
	CASINO_DATA_DIR=$(DATA) $(PY) -m uvicorn casino.api:app --reload

clean:
	rm -rf $(DATA) .pytest_cache

create-staff:    ## make create-staff U=amira R=admin
	$(PY) tools/create_staff.py --username $(U) --role $(R)
